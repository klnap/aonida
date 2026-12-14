import { trashedDocuments } from '../../content/public/trash-queries.js'
import { registeredLocales, resolveDisplayLocale } from '../../localization/public/locale-queries.js'
import { OperationError } from "aonida/errors"
import { hierarchySegment } from '../hierarchy.js'
import type { CompiledModel, HierarchyDatabaseOperations, HierarchyMode, HierarchyNode, HierarchyPlacement, HierarchySnapshot } from 'aonida/database'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { PostgresModelSchema, PhysicalTable } from 'aonida/database/postgres'

type Row = Record<string, unknown>
type Atomic = <T>(callback: (executor: Executor) => Promise<T>) => Promise<T>

export function postgresHierarchy(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, atomic: Atomic): HierarchyDatabaseOperations {
  const getModel = (id: string) => {
    const entry = models.get(id)
    if (!entry?.model.hierarchy) throw new OperationError('INVALID_OPERATION', `Model "${id}" does not support hierarchy.`)
    return entry
  }
  const hierarchyScope = async (model: string, requestedLocale?: string): Promise<{ locale: string; mode: HierarchyMode; version: number }> => {
    const [row] = await executor.execute(sql`SELECT mode, version FROM aonida_hierarchy.cms_hierarchy_settings WHERE model = ${model}`) as Row[]
    const mode: HierarchyMode = row?.mode === 'per-locale' ? 'per-locale' : 'global'
    const locale = mode === 'global' ? '' : await resolveDisplayLocale(executor, requestedLocale)
    if (mode === 'per-locale' && !locale) throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to edit this hierarchy.')
    return { locale, mode, version: Number(row?.version ?? 0) }
  }
  const readRows = async (model: string, locale: string, stage: 'draft' | 'published', db: Executor = executor): Promise<HierarchyNode[]> => {
    const rows = await db.execute(sql`SELECT document_id, parent_id, sibling_rank, mpath::text AS mpath, icon
      FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${model} AND locale = ${locale} AND stage = ${stage}
      ORDER BY parent_id NULLS FIRST, sibling_rank, document_id`) as Row[]
    return rows.map(row => ({
      id: String(row.document_id), parentId: typeof row.parent_id === 'string' ? row.parent_id : null,
      rank: Number(row.sibling_rank), mpath: String(row.mpath), icon: typeof row.icon === 'string' ? row.icon : null,
    }))
  }
  const snapshot = async (input: { model: string; locale?: string; stage?: 'draft' | 'published' }): Promise<HierarchySnapshot> => {
    const entry = getModel(input.model)
    const scope = await hierarchyScope(input.model, input.locale)
    const stage = input.stage ?? 'draft'
    const displayLocale = await resolveDisplayLocale(executor, input.locale)
    let nodes = await readRows(input.model, scope.locale, stage)
    nodes = await activeHierarchyNodes(executor, input.model, nodes)
    nodes = await decorateNodes(executor, entry, displayLocale, stage, nodes)
    return { model: input.model, mode: scope.mode, version: scope.version, nodes }
  }
  return {
    snapshot,
    async save(input) {
      getModel(input.model)
      return atomic(async tx => {
        const scope = await lockHierarchy(tx, input.model, input.locale)
        if (scope.version !== input.expectedVersion) throw staleVersion(input.model, scope.version)
        let current = await readRows(input.model, scope.locale, 'draft', tx)
        if (input.placements) {
          const trashedRows = await tx.execute(sql`SELECT document_id FROM ${trashedDocuments} trash WHERE model = ${input.model}`) as Row[]
          const trashedIds = new Set(trashedRows.map(row => String(row.document_id)))
          const submitted = new Set(input.placements.map(node => node.id))
          const retained = current.filter(node => trashedIds.has(node.id) && !submitted.has(node.id))
          const placements = [...input.placements]
          for (const hidden of retained) {
            const siblings = placements.filter(node => node.parentId === hidden.parentId)
            const rank = siblings.length ? Math.max(...siblings.map(node => node.rank)) + 1 : hidden.rank
            placements.push({ id: hidden.id, parentId: hidden.parentId, rank })
          }
          current = await persistPlacements(tx, getModel(input.model).document.name, input.model, scope.locale, placements, current)
        }
        if (input.icon) {
          if (!current.some(node => node.id === input.icon!.id)) throw new OperationError('INVALID_DOCUMENT_ID', 'The hierarchy document does not exist in this locale.')
          await tx.execute(sql`UPDATE aonida_hierarchy.cms_hierarchy_nodes SET icon = ${input.icon.value}
            WHERE model = ${input.model} AND locale NOT LIKE 'archive:%' AND stage = 'draft' AND document_id = ${input.icon.id}`)
          current = current.map(node => node.id === input.icon!.id ? { ...node, icon: input.icon!.value } : node)
        }
        await tx.execute(sql`UPDATE aonida_hierarchy.cms_hierarchy_settings SET version = version + 1, updated_at = clock_timestamp() WHERE model = ${input.model}`)
        const visibleCurrent = await activeHierarchyNodes(tx, input.model, current)
        const nodes = await decorateNodes(tx, getModel(input.model), await resolveDisplayLocale(tx, input.locale), 'draft', visibleCurrent)
        assertPathUniqueness(nodes)
        await validatePostgresPaths(tx, models, input.model, scope.mode === 'global' ? undefined : input.locale, 'draft')
        await validateAssignmentsAfterMove(tx, models, input.model, scope.mode === 'global' ? undefined : input.locale)
        return { model: input.model, mode: scope.mode, version: scope.version + 1, nodes }
      })
    },
    async setMode(input) {
      getModel(input.model)
      return atomic(async tx => {
        const scope = await lockHierarchy(tx, input.model, input.locale)
        if (scope.version !== input.expectedVersion) throw staleVersion(input.model, scope.version)
        if (scope.mode === input.mode) return { model: input.model, mode: scope.mode, version: scope.version, nodes: await decorateNodes(tx, getModel(input.model), await resolveDisplayLocale(tx, input.locale), 'draft', await readRows(input.model, scope.locale, 'draft', tx)) }
        const locales = [...new Set(input.locales)]
        if (input.mode === 'per-locale') {
          if (!locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Register at least one locale before splitting the hierarchy.')
          const basis = await readRows(input.model, '', 'draft', tx)
          for (const locale of locales) await copyTree(tx, input.model, '', locale, 'draft', basis)
          const published = await readRows(input.model, '', 'published', tx)
          for (const locale of locales) await copyTree(tx, input.model, '', locale, 'published', published)
        } else {
          if (!locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Register at least one locale before merging the hierarchy.')
          const reference = input.referenceLocale
          const trees = await Promise.all(locales.map(async locale => ({ locale, nodes: await readRows(input.model, locale, 'draft', tx) })))
          const signature = (nodes: readonly HierarchyNode[]) => JSON.stringify([...orderedPlacements(nodes)].sort((a, b) => a.id.localeCompare(b.id)).map(({ id, parentId, rank }) => [id, parentId, rank]))
          const publishedTrees = await Promise.all(locales.map(async locale => ({ locale, nodes: await readRows(input.model, locale, 'published', tx) })))
          const divergentDraft = trees.some(tree => signature(tree.nodes) !== signature(trees[0]!.nodes))
          const divergentPublished = publishedTrees.some(tree => signature(tree.nodes) !== signature(publishedTrees[0]!.nodes))
          if ((divergentDraft || divergentPublished) && !reference) throw new OperationError('CONCURRENCY_CONFLICT', 'Locale hierarchies differ. Choose a reference locale to merge them.', { params: { requiresReferenceLocale: true } })
          const selected = trees.find(tree => tree.locale === reference) ?? trees[0]!
          if (reference && !trees.some(tree => tree.locale === reference)) throw new OperationError('INVALID_LOCALIZATION', 'The reference locale is not registered.')
          const missingDraft = trees.flatMap(tree => tree.nodes.filter(node => !selected.nodes.some(candidate => candidate.id === node.id)).map(node => node.id))
          if (missingDraft.length) throw hierarchyConflict('The selected reference locale is missing documents from another hierarchy.', missingDraft)
          const publishedChoice = publishedTrees.find(tree => tree.locale === reference) ?? publishedTrees[0]!
          const missingPublished = publishedTrees.flatMap(tree => tree.nodes.filter(node => !publishedChoice.nodes.some(candidate => candidate.id === node.id)).map(node => node.id))
          if (missingPublished.length) throw hierarchyConflict('The selected reference locale is missing published documents from another hierarchy.', missingPublished)
          for (const tree of trees) await copyTree(tx, input.model, tree.locale, `archive:${scope.version + 1}:${tree.locale}`, 'draft', tree.nodes)
          await copyTree(tx, input.model, selected.locale, '', 'draft', selected.nodes)
          for (const tree of publishedTrees) await copyTree(tx, input.model, tree.locale, `archive:${scope.version + 1}:${tree.locale}`, 'published', tree.nodes)
          await copyTree(tx, input.model, publishedChoice.locale, '', 'published', publishedChoice.nodes)
        }
        await tx.execute(sql`INSERT INTO aonida_hierarchy.cms_hierarchy_settings (model, mode, version) VALUES (${input.model}, ${input.mode}, 1)
          ON CONFLICT (model) DO UPDATE SET mode = EXCLUDED.mode, version = cms_hierarchy_settings.version + 1, updated_at = clock_timestamp()`)
        const nextLocale = input.mode === 'global' ? '' : input.locale ?? locales[0]!
        const nodes = await decorateNodes(tx, getModel(input.model), await resolveDisplayLocale(tx, input.locale), 'draft', await readRows(input.model, nextLocale, 'draft', tx))
        await validatePostgresPaths(tx, models, input.model, input.mode === 'global' ? undefined : input.locale, 'draft')
        await validateAssignmentsAfterMove(tx, models, input.model, input.mode === 'global' ? undefined : input.locale)
        return { model: input.model, mode: input.mode, version: scope.version + 1, nodes }
      })
    },
    async relatedIds(input) {
      getModel(input.model)
      const source = models.get(input.sourceModel)
      const field = source && findCompiledField(source.model.fields, input.field)
      if (!field || field.type !== 'relationship' || field.relationTo !== input.model || !field.inverse) throw new OperationError('INVALID_FIELD', 'The requested inverse hierarchy relation is unavailable.')
      const scope = await hierarchyScope(input.model, input.locale)
      const stage = input.stage ?? 'draft'
      const [root] = await executor.execute(sql`SELECT mpath::text AS mpath FROM aonida_hierarchy.cms_hierarchy_nodes
        WHERE model = ${input.model} AND locale = ${scope.locale} AND stage = ${stage} AND document_id = ${input.id}`) as { mpath: string }[]
      if (!root) return []
      const physicalSource = source!
      const relation = physicalSource.relations.find(item => item.field.path === input.field && item.field.relationTo === input.model)
      const sourceTable = field.localized
        ? (stage === 'published' ? physicalSource.publishedLocalized ?? physicalSource.localized : physicalSource.localized)
        : (stage === 'published' ? physicalSource.publishedDocument ?? physicalSource.document : physicalSource.document)
      const relationTable = relation && stage === 'published' ? relation.publishedName ?? relation.name : relation?.name
      const column = sourceTable?.columns.find(candidate => candidate.fieldPath?.join('.') === field.path)
      if (!sourceTable || (!field.hasMany && !column)) throw new OperationError('INVALID_FIELD', 'The inverse relationship storage is unavailable.')
      const targets = input.scope === 'direct'
        ? sql`ARRAY[${input.id}]::text[]`
        : sql`ARRAY(SELECT document_id FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${input.model} AND locale = ${scope.locale}
          AND stage = ${stage} AND mpath <@ ${root.mpath}::ltree)`
      if (field.hasMany && !relationTable) throw new OperationError('INVALID_FIELD', 'The inverse relationship storage is unavailable.')
      const localeCondition = field.localized
        ? sql`AND s.locale = ${input.sourceLocale ?? input.locale ?? (await resolveDisplayLocale(executor))}`
        : sql` `
      if (!field.hasMany && column) {
        const owners = await executor.execute(sql`SELECT DISTINCT ${field.localized ? sql`s.parent_id` : sql`s.id`} AS id
          FROM ${sql.identifier(sourceTable.name)} s WHERE s.${sql.identifier(column.name)} = ANY(${targets}) ${localeCondition}`) as Row[]
        return [...new Set(owners.map(row => String(row.id)))].sort()
      }
      const owners = await executor.execute(sql`SELECT DISTINCT ${field.localized ? sql`s.parent_id` : sql`rel.source_id`} AS id
        FROM ${sql.identifier(relationTable!)} rel
        ${field.localized ? sql`JOIN ${sql.identifier(sourceTable.name)} s ON s.id = rel.source_id` : sql``}
        WHERE rel.target_id = ANY(${targets}) ${localeCondition}`) as Row[]
      return [...new Set(owners.map(row => String(row.id)))].sort()
    },
    async place(input) {
      getModel(input.model)
      await atomic(async tx => {
        const scope = await lockHierarchy(tx, input.model, input.locale)
        const nodes = await readRows(input.model, scope.locale, 'draft', tx)
        if (nodes.some(node => node.id === input.id)) return
        const parent = input.parentId ? nodes.find(node => node.id === input.parentId) : undefined
        if (input.parentId && !parent) throw hierarchyConflict('The selected parent is outside this hierarchy.', [input.id, input.parentId])
        const siblingRanks = nodes.filter(node => node.parentId === input.parentId).map(node => node.rank)
        const rank = siblingRanks.length ? Math.max(...siblingRanks) + 1 : 0
        const mpath = parent ? `${parent.mpath}.${hierarchySegment(input.id)}` : hierarchySegment(input.id)
        await tx.execute(sql`INSERT INTO aonida_hierarchy.cms_hierarchy_nodes(model, locale, stage, document_id, parent_id, mpath, sibling_rank)
          VALUES (${input.model}, ${scope.locale}, 'draft', ${input.id}, ${input.parentId}, ${mpath}::ltree, ${rank})`)
        await validatePostgresPaths(tx, models, input.model, scope.mode === 'global' ? undefined : input.locale, 'draft')
        await validateAssignmentsAfterMove(tx, models, input.model, scope.mode === 'global' ? undefined : input.locale)
        await tx.execute(sql`UPDATE aonida_hierarchy.cms_hierarchy_settings SET version = version + 1, updated_at = clock_timestamp() WHERE model = ${input.model}`)
      })
    },
    async publish(input) {
      getModel(input.model)
      return atomic(async tx => {
        const scope = await lockHierarchy(tx, input.model, input.locale)
        const draft = await readRows(input.model, scope.locale, 'draft', tx)
        const draftNode = draft.find(node => node.id === input.id)
        if (!draftNode) return false
        const published = await readRows(input.model, scope.locale, 'published', tx)
        if (draftNode.parentId && !published.some(node => node.id === draftNode.parentId)) {
          throw hierarchyConflict('Publish the selected parent before publishing this hierarchy placement.', [input.id, draftNode.parentId])
        }
        const existingPublished = published.find(node => node.id === input.id)
        if (existingPublished && existingPublished.parentId === draftNode.parentId && existingPublished.rank === draftNode.rank && existingPublished.icon === draftNode.icon) return false
        const placementById = new Map(published.map(node => [node.id, { id: node.id, parentId: node.parentId, rank: node.rank }]))
        placementById.set(input.id, { id: input.id, parentId: draftNode.parentId, rank: draftNode.rank })
        const parentChain = (id: string, active: Set<string>): string => {
          if (active.has(id)) throw hierarchyConflict('The published hierarchy contains a cycle.', [...active, id])
          active.add(id)
          const item = placementById.get(id)
          if (!item) throw hierarchyConflict('The published parent is unavailable.', [id])
          const parent = item.parentId ? `${parentChain(item.parentId, active)}.` : ''
          active.delete(id)
          return `${parent}${hierarchySegment(id)}`
        }
        const byId = new Map(published.map(node => [node.id, node]))
        const updated = [...placementById.values()].map(item => {
          const previous = byId.get(item.id)
          return {
            ...item, mpath: parentChain(item.id, new Set()),
            icon: item.id === input.id ? draftNode.icon : previous?.icon ?? null,
          }
        })
        await copyTree(tx, input.model, scope.locale, scope.locale, 'published', updated)
        await validateAssignmentsAfterMove(tx, models, input.model, scope.mode === 'global' ? undefined : input.locale, 'published')
        await tx.execute(sql`UPDATE aonida_hierarchy.cms_hierarchy_settings SET version = version + 1, updated_at = clock_timestamp() WHERE model = ${input.model}`)
        return true
      })
    },
    async unpublish(input) {
      const entry = getModel(input.model)
      return atomic(async tx => {
        const scope = await lockHierarchy(tx, input.model, input.locale)
        const children = await tx.execute(sql`SELECT document_id FROM aonida_hierarchy.cms_hierarchy_nodes
          WHERE model = ${input.model} AND locale = ${scope.locale} AND stage = 'published' AND parent_id = ${input.id}`) as Row[]
        const childIds = children.map(row => String(row.document_id))
        if (childIds.length) {
          const childTable = input.locale && entry.publishedLocalized ? entry.publishedLocalized : entry.publishedDocument
          const activeChildren: Row[] = childTable
            ? await tx.execute(input.locale && entry.publishedLocalized
              ? sql`SELECT parent_id FROM ${sql.identifier(childTable.name)} WHERE locale = ${input.locale} AND parent_id = ANY(${childIds}::text[])`
              : sql`SELECT id FROM ${sql.identifier(childTable.name)} WHERE id = ANY(${childIds}::text[])`) as Row[]
            : childIds.map(id => ({ id }))
          if (activeChildren.length) throw hierarchyConflict('Move or unpublish child documents before unpublishing this hierarchy node.', [input.id, ...activeChildren.map(row => String(row.parent_id ?? row.id))])
        }
        if (scope.mode === 'global' && input.locale && entry.publishedLocalized) {
          const [remaining] = await tx.execute(sql`SELECT 1 FROM ${sql.identifier(entry.publishedLocalized.name)}
            WHERE parent_id = ${input.id} AND locale <> ${input.locale} LIMIT 1`) as Row[]
          if (remaining) return true
          const activeChildIds = childIds.length ? await tx.execute(sql`SELECT DISTINCT child.parent_id AS id FROM ${sql.identifier(entry.publishedLocalized.name)} child
            WHERE child.parent_id = ANY(${childIds}::text[])`) as Row[] : []
          if (activeChildIds.length) throw hierarchyConflict('Move or unpublish child documents before unpublishing this hierarchy node.', [input.id, ...activeChildIds.map(row => String(row.id))])
        }
        const result = await tx.execute(sql`DELETE FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${input.model} AND locale = ${scope.locale}
          AND stage = 'published' AND document_id = ${input.id} RETURNING document_id`) as Row[]
        if (result.length) await tx.execute(sql`UPDATE aonida_hierarchy.cms_hierarchy_settings SET version = version + 1, updated_at = clock_timestamp() WHERE model = ${input.model}`)
        return result.length > 0
      })
    },
    async pending(input) {
      getModel(input.model)
      const scope = await hierarchyScope(input.model, input.locale)
      if (!input.ids.length) return []
      const [draft, published] = await Promise.all([
        readRows(input.model, scope.locale, 'draft'),
        readRows(input.model, scope.locale, 'published'),
      ])
      const draftById = new Map(draft.map(node => [node.id, node]))
      const publishedById = new Map(published.map(node => [node.id, node]))
      const changedOrder = changedSiblingOrder(draft, published)
      return input.ids.filter(id => {
        const working = draftById.get(id)
        const live = publishedById.get(id)
        return Boolean(working && (!live || working.parentId !== live.parentId || changedOrder.has(id) || working.icon !== live.icon))
      })
    },
    async validatePaths(input) {
      const entry = models.get(input.model)
      if (!entry?.model.path) return
      await validatePostgresPaths(executor, models, input.model, input.locale, input.stage ?? 'draft')
    },
    async guardTrash(input) {
      if (!models.get(input.model)?.model.hierarchy) return
      const children = await executor.execute(sql`SELECT node.document_id FROM aonida_hierarchy.cms_hierarchy_nodes node
        WHERE node.model = ${input.model} AND node.stage = 'draft' AND node.parent_id = ${input.id}
          AND node.locale NOT LIKE 'archive:%'
          AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} trash WHERE trash.model = node.model AND trash.document_id = node.document_id)
        ORDER BY node.locale, node.sibling_rank, node.document_id`) as Row[]
      if (children.length) throw hierarchyConflict('Move or trash child documents before trashing this hierarchy node.', [input.id, ...children.map(row => String(row.document_id))])
    },
    async discardDraft(input) {
      getModel(input.model)
      await atomic(async tx => {
        const scope = await lockHierarchy(tx, input.model, input.locale)
        const draft = await readRows(input.model, scope.locale, 'draft', tx)
        const published = await readRows(input.model, scope.locale, 'published', tx)
        const publishedNode = published.find(node => node.id === input.id)
        const draftNode = draft.find(node => node.id === input.id)
        if (!draftNode) return
        if (!publishedNode) {
          const children = draft.filter(node => node.parentId === input.id)
          if (children.length) throw hierarchyConflict('Move or remove child placements before discarding this unpublished hierarchy node.', [input.id, ...children.map(node => node.id)])
          await tx.execute(sql`DELETE FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${input.model} AND locale = ${scope.locale} AND stage = 'draft' AND document_id = ${input.id}`)
        } else {
          const placements = orderedPlacements(draft.map(node => node.id === input.id
            ? { id: node.id, parentId: publishedNode.parentId, rank: publishedNode.rank }
            : { id: node.id, parentId: node.parentId, rank: node.rank }))
          await persistPlacements(tx, getModel(input.model).document.name, input.model, scope.locale, placements, draft)
        }
        await tx.execute(sql`UPDATE aonida_hierarchy.cms_hierarchy_settings SET version = version + 1, updated_at = clock_timestamp() WHERE model = ${input.model}`)
      })
    },
  }
}

export async function validatePostgresPaths(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, modelId: string, requestedLocale: string | undefined, stage: 'draft' | 'published'): Promise<void> {
  const entry = models.get(modelId)
  if (!entry?.model.path) return
  const slugField = entry.model.fields.find(field => field.name === 'slug' && field.dataType === 'string')
  if (!slugField) return
  const allLocales = slugField.localized ? await registeredLocales(executor) : ['']
  const locales = slugField.localized
    ? requestedLocale ? [requestedLocale] : allLocales
    : ['']
  if (entry.model.hierarchy) {
    const setting = await resolveHierarchyScope(executor, modelId)
    const scopes = setting.mode === 'global' ? locales : requestedLocale ? locales : allLocales
    for (const locale of scopes) {
      const tree = await readRowsFor(executor, modelId, setting.mode === 'global' ? '' : locale, stage)
      const decorated = await decorateNodes(executor, entry, locale || await resolveDisplayLocale(executor), stage, tree)
      assertPathUniqueness(decorated)
    }
    return
  }
  for (const locale of locales) {
    const table = stage === 'published' && entry.publishedDocument ? entry.publishedDocument : entry.document
    const localized = stage === 'published' && entry.publishedLocalized ? entry.publishedLocalized : entry.localized
    const selectedTable = slugField.localized ? localized : table
    const column = selectedTable?.columns.find(candidate => candidate.fieldPath?.length === 1 && candidate.fieldPath[0] === 'slug')
    if (!selectedTable || !column) continue
    const rows = slugField.localized
      ? await executor.execute(sql`SELECT parent_id AS id, ${sql.identifier(column.name)} AS slug FROM ${sql.identifier(selectedTable.name)} WHERE locale = ${locale}`) as Row[]
      : await executor.execute(sql`SELECT id, ${sql.identifier(column.name)} AS slug FROM ${sql.identifier(selectedTable.name)}`) as Row[]
    const paths = rows.flatMap(row => {
      const segment = pathSegment(typeof row.slug === 'string' ? row.slug : undefined)
      return segment ? [{ id: String(row.id), path: `/${segment}` }] : []
    })
    assertUnique(paths)
  }
}

async function resolveHierarchyScope(executor: Executor, model: string): Promise<{ mode: HierarchyMode }> {
  const [row] = await executor.execute(sql`SELECT mode FROM aonida_hierarchy.cms_hierarchy_settings WHERE model = ${model}`) as Row[]
  return { mode: row?.mode === 'per-locale' ? 'per-locale' : 'global' }
}

async function readRowsFor(executor: Executor, model: string, locale: string, stage: 'draft' | 'published'): Promise<HierarchyNode[]> {
  const rows = await executor.execute(sql`SELECT document_id, parent_id, sibling_rank, mpath::text AS mpath, icon FROM aonida_hierarchy.cms_hierarchy_nodes
    WHERE model = ${model} AND locale = ${locale} AND stage = ${stage} ORDER BY parent_id NULLS FIRST, sibling_rank, document_id`) as Row[]
  const nodes = rows.map(row => ({ id: String(row.document_id), parentId: typeof row.parent_id === 'string' ? row.parent_id : null, rank: Number(row.sibling_rank), mpath: String(row.mpath), icon: typeof row.icon === 'string' ? row.icon : null }))
  return activeHierarchyNodes(executor, model, nodes)
}

async function activeHierarchyNodes(executor: Executor, model: string, nodes: readonly HierarchyNode[]): Promise<HierarchyNode[]> {
  if (!nodes.length) return []
  const rows = await executor.execute(sql`SELECT document_id FROM ${trashedDocuments} trash WHERE model = ${model} AND document_id = ANY(${nodes.map(node => node.id)}::text[])`) as Row[]
  const trashed = new Set(rows.map(row => String(row.document_id)))
  return nodes.filter(node => !trashed.has(node.id))
}

function changedSiblingOrder(draft: readonly HierarchyNode[], published: readonly HierarchyNode[]): Set<string> {
  const draftGroups = new Map<string, HierarchyNode[]>()
  const publishedGroups = new Map<string, HierarchyNode[]>()
  for (const [items, groups] of [[draft, draftGroups], [published, publishedGroups]] as const) {
    for (const item of items) {
      const key = item.parentId ?? ''
      const siblings = groups.get(key) ?? []
      siblings.push(item)
      groups.set(key, siblings)
    }
  }
  const changed = new Set<string>()
  for (const [parent, draftSiblings] of draftGroups) {
    const publishedSiblings = publishedGroups.get(parent) ?? []
    const common = new Set(publishedSiblings.map(item => item.id))
    const before = [...publishedSiblings].filter(item => draftSiblings.some(candidate => candidate.id === item.id)).sort((a,b) => a.rank-b.rank || a.id.localeCompare(b.id)).map(item => item.id)
    const after = [...draftSiblings].filter(item => common.has(item.id)).sort((a,b) => a.rank-b.rank || a.id.localeCompare(b.id)).map(item => item.id)
    if (before.join('|') !== after.join('|')) {
      const beforeIndex = new Map(before.map((id,index) => [id,index]))
      const afterIndex = new Map(after.map((id,index) => [id,index]))
      for (const id of after) if (beforeIndex.get(id) !== afterIndex.get(id)) changed.add(id)
    }
  }
  return changed
}

async function lockHierarchy(executor: Executor, model: string, requestedLocale?: string) {
  await executor.execute(sql`INSERT INTO aonida_hierarchy.cms_hierarchy_settings(model) VALUES (${model}) ON CONFLICT DO NOTHING`)
  const [row] = await executor.execute(sql`SELECT mode, version FROM aonida_hierarchy.cms_hierarchy_settings WHERE model = ${model} FOR UPDATE`) as Row[]
  const mode: HierarchyMode = row?.mode === 'per-locale' ? 'per-locale' : 'global'
  const locale = mode === 'global' ? '' : await resolveDisplayLocale(executor, requestedLocale)
  if (mode === 'per-locale' && !locale) throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to edit this hierarchy.')
  return { mode, locale, version: Number(row?.version ?? 0) }
}

async function persistPlacements(executor: Executor, tableName: string, model: string, locale: string, placements: readonly HierarchyPlacement[], oldNodes: readonly HierarchyNode[]): Promise<HierarchyNode[]> {
  const ids = new Set(placements.map(item => item.id))
  if (ids.size !== placements.length) throw hierarchyConflict('A document appears more than once in the proposed hierarchy.', placements.map(item => item.id))
  const oldIds = new Set(oldNodes.map(node => node.id))
  if ([...oldIds].some(id => !ids.has(id))) throw hierarchyConflict('The proposed hierarchy must preserve every existing placement.', [...oldIds].filter(id => !ids.has(id)))
  const validIds = await executor.execute(sql`SELECT id FROM ${sql.identifier(tableName)} WHERE id = ANY(${[...ids]}::text[])`) as Row[]
  if (validIds.length !== ids.size) throw hierarchyConflict('A hierarchy document is unavailable.', [...ids].filter(id => !validIds.some(row => row.id === id)))
  const byId = new Map(placements.map(item => [item.id, item]))
  const groupedRanks = new Set<string>()
  for (const item of placements) {
    if (!Number.isSafeInteger(item.rank) || item.rank < 0 || item.parentId === item.id || item.parentId !== null && !ids.has(item.parentId)) {
      throw hierarchyConflict('The proposed hierarchy contains an invalid parent or rank.', [item.id])
    }
    const key = `${item.parentId ?? ''}/${item.rank}`
    if (groupedRanks.has(key)) throw hierarchyConflict('Sibling ordering must be unique.', placements.filter(candidate => candidate.parentId === item.parentId && candidate.rank === item.rank).map(candidate => candidate.id))
    groupedRanks.add(key)
  }
  const paths = new Map<string, string>()
  const visiting = new Set<string>()
  const pathFor = (id: string): string => {
    const known = paths.get(id)
    if (known) return known
    if (visiting.has(id)) throw hierarchyConflict('A hierarchy document cannot be placed below its descendant.', [...visiting, id])
    visiting.add(id)
    const item = byId.get(id)!
    const segment = hierarchySegment(id)
    const path = item.parentId ? `${pathFor(item.parentId)}.${segment}` : segment
    visiting.delete(id)
    paths.set(id, path)
    return path
  }
  const old = new Map(oldNodes.map(node => [node.id, node]))
  const nodes = placements.map(item => ({
    id: item.id, parentId: item.parentId, rank: item.rank, mpath: pathFor(item.id), icon: old.get(item.id)?.icon ?? null,
  }))
  await executor.execute(sql`DELETE FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${model} AND locale = ${locale} AND stage = 'draft'`)
  for (const node of nodes) await executor.execute(sql`INSERT INTO aonida_hierarchy.cms_hierarchy_nodes(model, locale, stage, document_id, parent_id, mpath, sibling_rank, icon)
    VALUES (${model}, ${locale}, 'draft', ${node.id}, ${node.parentId}, ${node.mpath}::ltree, ${node.rank}, ${node.icon})`)
  return nodes
}

async function copyTree(executor: Executor, model: string, fromLocale: string, toLocale: string, stage: 'draft' | 'published', nodes: readonly HierarchyNode[]) {
  await executor.execute(sql`DELETE FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${model} AND locale = ${toLocale} AND stage = ${stage}`)
  for (const node of nodes) await executor.execute(sql`INSERT INTO aonida_hierarchy.cms_hierarchy_nodes(model, locale, stage, document_id, parent_id, mpath, sibling_rank, icon)
    VALUES (${model}, ${toLocale}, ${stage}, ${node.id}, ${node.parentId}, ${node.mpath}::ltree, ${node.rank}, ${node.icon})`)
  void fromLocale
}

async function decorateNodes(executor: Executor, entry: PostgresModelSchema, locale: string, stage: 'draft' | 'published', nodes: readonly HierarchyNode[]): Promise<HierarchyNode[]> {
  if (!nodes.length) return []
  const model = entry.model
  const published = stage === 'published' && entry.publishedDocument ? entry.publishedDocument : entry.document
  const localized = stage === 'published' && entry.publishedLocalized ? entry.publishedLocalized : entry.localized
  const titleField = model.fields.find(field => ['title', 'name', 'label'].includes(field.name) && field.dataType === 'string')
  const slugField = model.path ? model.fields.find(field => field.name === 'slug' && field.dataType === 'string') : undefined
  const fieldColumn = (table: PhysicalTable | undefined, field: CompiledModel['fields'][number] | undefined) =>
    field && table?.columns.find(column => column.fieldPath?.length === 1 && column.fieldPath[0] === field.name)
  const titleColumn = fieldColumn(titleField?.localized ? localized : published, titleField)
  const slugColumn = fieldColumn(slugField?.localized ? localized : published, slugField)
  const selected = [titleColumn, slugColumn].filter(Boolean)
  const joinsLocale = Boolean((titleField?.localized || slugField?.localized) && localized && locale)
  const data = selected.length ? await executor.execute(sql`SELECT p.id, ${titleColumn ? sql`${titleField?.localized ? sql`l` : sql`p`}.${sql.identifier(titleColumn.name)} AS title` : sql`NULL::text AS title`},
      ${slugColumn ? sql`${slugField?.localized ? sql`l` : sql`p`}.${sql.identifier(slugColumn.name)} AS slug` : sql`NULL::text AS slug`}
    FROM ${sql.identifier(published.name)} p
    ${joinsLocale ? sql`LEFT JOIN ${sql.identifier(localized!.name)} l ON l.parent_id = p.id AND l.locale = ${locale}` : sql``}
    WHERE p.id = ANY(${nodes.map(node => node.id)}::text[])`) as Row[] : []
  const values = new Map(data.map(row => [String(row.id), { title: typeof row.title === 'string' ? row.title : undefined, slug: typeof row.slug === 'string' ? row.slug : undefined }]))
  const slugFor = async (node: HierarchyNode): Promise<string | null> => {
    if (!model.path) return null
    if (model.path.mode === 'slug') {
      const segment = pathSegment(values.get(node.id)?.slug)
      return segment ? `/${segment}` : null
    }
    const segments = node.mpath.split('.')
    const output: string[] = []
    for (const id of segments) {
      const segment = pathSegment(values.get(id)?.slug)
      if (!segment) return null
      output.push(segment)
    }
    return `/${output.join('/')}`
  }
  return Promise.all(nodes.map(async node => {
    const item = values.get(node.id)
    return { ...node, title: item?.title ?? node.id, path: await slugFor(node) }
  }))
}

export async function lockAssignments(executor: Executor, model: string): Promise<void> {
  await executor.execute(sql`INSERT INTO aonida_hierarchy.cms_hierarchy_settings (model) VALUES (${model}) ON CONFLICT DO NOTHING`)
  await executor.execute(sql`SELECT model FROM aonida_hierarchy.cms_hierarchy_settings WHERE model = ${model} FOR SHARE`)
}

export async function validateAssignmentsAfterMove(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, targetModel: string, requestedLocale?: string, stage: 'draft' | 'published' = 'draft'): Promise<void> {
  const target = models.get(targetModel)
  if (!target) return
  const scope = await resolveHierarchyScope(executor, targetModel)
  const scopes = scope.mode === 'global' ? [''] : requestedLocale ? [requestedLocale] : await registeredLocales(executor)
  for (const source of models.values()) {
    for (const relation of source.relations) {
      const field = relation.field
      if (relation.targetModel !== targetModel || field.assignment !== 'non-overlapping') continue
      const relationTable = stage === 'published' ? relation.publishedName ?? relation.name : relation.name
      const sourceTable = field.localized
        ? (stage === 'published' ? source.publishedLocalized ?? source.localized : source.localized)
        : (stage === 'published' ? source.publishedDocument ?? source.document : source.document)
      if (!sourceTable) continue
      const sourceLocales = field.localized ? (requestedLocale ? [requestedLocale] : await registeredLocales(executor)) : ['']
      for (const hierarchyLocale of scopes) {
        for (const sourceLocale of (field.localized ? sourceLocales.filter(locale => scope.mode === 'global' || locale === hierarchyLocale) : [''])) {
        let conflicts: Row[]
        if (field.hasMany) {
          conflicts = await executor.execute(sql`SELECT DISTINCT a.source_id AS source_id, a.target_id AS left_id, b.target_id AS right_id
            FROM ${sql.identifier(relationTable)} a JOIN ${sql.identifier(relationTable)} b ON a.source_id = b.source_id AND a.target_id < b.target_id
            JOIN aonida_hierarchy.cms_hierarchy_nodes left_node ON left_node.model = ${targetModel} AND left_node.locale = ${hierarchyLocale} AND left_node.stage = ${stage} AND left_node.document_id = a.target_id
            JOIN aonida_hierarchy.cms_hierarchy_nodes right_node ON right_node.model = ${targetModel} AND right_node.locale = ${hierarchyLocale} AND right_node.stage = ${stage} AND right_node.document_id = b.target_id
            ${field.localized ? sql`JOIN ${sql.identifier(sourceTable.name)} source_doc ON source_doc.id = a.source_id` : sql``}
            WHERE (left_node.mpath @> right_node.mpath OR left_node.mpath <@ right_node.mpath)
            ${field.localized ? sql`AND source_doc.locale = ${sourceLocale}` : sql``}`) as Row[]
        } else {
          continue
        }
        if (conflicts.length) throw new OperationError('RELATIONSHIP_CONFLICT', `A non-overlapping relationship in "${source.model.id}.${field.path}" assigns both an ancestor and descendant.`, { params: { documentIds: [...new Set(conflicts.flatMap(row => [String(row.left_id), String(row.right_id)]))].join(',') } })
        }
      }
    }
  }
}

function assertUnique(paths: readonly {id:string; path:string}[]): void {
  const seen = new Map<string,string>()
  for (const item of paths) {
    const prior = seen.get(item.path)
    if (prior) throw hierarchyConflict(`The content path "${item.path}" is already used by another document.`, [prior, item.id])
    seen.set(item.path, item.id)
  }
}

function pathSegment(value: string | undefined): string | null {
  if (value === undefined || value === '') return null
  const segment = value.trim()
  if (!segment) return null
  if (segment !== value || segment === '.' || segment === '..' || /[\\/%?#\s]/.test(segment)) {
    throw new OperationError('INVALID_FIELD', 'Enter a slug without spaces or URL separators.')
  }
  return segment
}
function findCompiledField(fields: readonly import('aonida/database').CompiledField[], path: string): import('aonida/database').CompiledField | undefined {
  for (const field of fields) {
    if (field.path === path) return field
    const nested = field.fields && findCompiledField(field.fields, path)
    if (nested) return nested
    for (const block of field.blocks ?? []) {
      const nestedBlock = findCompiledField(block.fields, path)
      if (nestedBlock) return nestedBlock
    }
  }
  return undefined
}
function assertPathUniqueness(nodes: readonly HierarchyNode[]): void {
  const paths = new Map<string, string>()
  for (const node of nodes) {
    if (!node.path) continue
    const previous = paths.get(node.path)
    if (previous) throw hierarchyConflict(`The content path "${node.path}" is already used by another document.`, [previous, node.id])
    paths.set(node.path, node.id)
  }
}
function orderedPlacements(nodes: readonly Pick<HierarchyNode, 'id' | 'parentId' | 'rank'>[]): { id: string; parentId: string | null; rank: number }[] {
  const grouped = new Map<string, typeof nodes[number][]>()
  for (const node of nodes) {
    const key = node.parentId ?? ''
    const siblings = grouped.get(key) ?? []
    siblings.push(node)
    grouped.set(key, siblings)
  }
  const order = new Map<string, number>()
  for (const siblings of grouped.values()) siblings.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).forEach((node, index) => order.set(node.id, index))
  return nodes.map(node => ({ ...node, rank: order.get(node.id)! }))
}
function hierarchyConflict(message: string, ids: readonly string[]): OperationError {
  return new OperationError('RELATIONSHIP_CONFLICT', message, { params: { documentIds: [...new Set(ids)].join(',') } })
}
function staleVersion(model: string, version: number): OperationError {
  return new OperationError('CONCURRENCY_CONFLICT', `The hierarchy for "${model}" changed. Reload it before saving.`, { params: { currentVersion: version } })
}
