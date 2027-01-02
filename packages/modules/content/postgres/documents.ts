import { measurementKey } from 'aonida/models/measurement'
import { databaseWindow } from 'aonida/database/postgres/pagination'
import { postgresAdministrativeMatches } from './search.js'
import { tagPredicate } from './tags.js'
import { fieldLeases } from './leases.js'
import { postgresContentReleases, releaseHasUnknownRevisionPins, releaseUsesDocument } from '../publication/postgres/content-releases.js'
import { pendingPublicationUsesDocument, postgresPublicationSchedules } from '../publication/postgres/publication-schedules.js'
import { documentSource, localizedSource, relationSource, releaseSource } from 'aonida/database/postgres/document-source'
import { includesMissingLocale } from '../query.js'
import { effectiveModelLocales } from '../../localization/localization.js'
import { ModelNotFoundError, OperationError } from "aonida/errors"
import { createArrayItemId, createBlockInstanceId, isDocumentId } from 'aonida/models/identity'
import { filterConditionSql } from 'aonida/database/postgres/filter-condition'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { PhysicalColumn, PhysicalRelation, PhysicalTable, PostgresModelSchema } from 'aonida/database/postgres'
import { equalContent } from '../diff.js'
import { openField, sealField, transformSnapshot, exactToken, firstRow, isRecord, rowsOf, safeOperation, timestampValue } from 'aonida/database/postgres/result'
import { editorialFeedMaxLimit, editorialFeedModes } from "aonida/database"
import type {
  CompiledField, DatabaseConnectionContext, DatabaseOperations, DatabasePredicate, DatabasePredicateCondition, DatabaseSort,
  DocumentData, DocumentReference, EditorialFeedEntry, EditorialFeedQuery, JsonValue,
  ContentReferenceIndexRecord, LocalizationDatabaseOperations, OperationRecordQuery, StoredDocument,
  StoredDocumentResult, StoredLocalizedDocument, StoredOperationRecord, StoredTrashEntry,
} from "aonida/database"

const historyOrder = [{ expression: sql`created_at`, direction: 'desc' }, { expression: sql`id`, direction: 'desc' }] as const
function historyWindow(input: { window?: import('aonida/database/postgres/pagination').WindowRequest; limit: number; offset: number }) {
  return input.window ?? { plan: { mode: 'page' as const, limit: input.limit, page: 1 + input.offset / input.limit, offset: input.offset, total: true }, secret: undefined, binding: undefined }
}

type RunAtomic = <T>(callback: (executor: Executor) => Promise<T>) => Promise<T>
type ModelMap = ReadonlyMap<string, PostgresModelSchema>
type ValidateHierarchy = (executor: Executor, models: ModelMap, model: string, locale: string | undefined, stage: 'draft' | 'published') => Promise<void>
interface DocumentDomains {
  localization(executor: Executor): LocalizationDatabaseOperations
  media(executor: Executor, readData: typeof extractData): {
    operations: NonNullable<DatabaseConnectionContext['media']>
    insertRevision(input: Parameters<DatabaseOperations['insertRevision']>[0]): Promise<number>
    removeRevisionReferences(ids: readonly string[]): Promise<void>
    purgeReferences(input: DocumentReference): Promise<void>
    deleteRevisions(input: DocumentReference): Promise<void>
  }
  removeRankings(executor: Executor, input: DocumentReference, orderable: boolean, hasRankings: boolean): Promise<void>
  removeLocaleRanking(executor: Executor, input: Parameters<DatabaseOperations['deleteLocalizedDocument']>[0]): Promise<void>
  releaseUsesRevision(id: SQL): SQL
  commentCounts(input: DocumentReference): SQL
  purgeComments(executor: Executor, input: DocumentReference): Promise<void>
  lockAssignments(executor: Executor, model: string): Promise<void>
  validateAssignments: ValidateHierarchy
  validatePaths: ValidateHierarchy
}
type Scope = 'document' | 'localized'

function trashRecordPredicateSql(predicate: DatabasePredicate, model: PostgresModelSchema): SQL {
  const localized = containsLocalizedPredicate(predicate)
  const expression = trashRecordPredicateExpression(predicate, model)
  if (!localized) return expression
  if (!model.localized) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized record conditions require localized storage.')
  // Trash exposes a document-wide title, locale list and search. Null conditions and empty sets grant no access.
  return sql`(SELECT bool_and((${expression}) IS TRUE) FROM ${localizedSource(model)} localized_candidate
    WHERE localized_candidate.parent_id = candidate.id) IS TRUE`
}

function containsLocalizedPredicate(predicate: DatabasePredicate): boolean {
  return 'predicates' in predicate ? predicate.predicates.some(containsLocalizedPredicate) : predicate.localized
}

function trashRecordPredicateExpression(predicate: DatabasePredicate, model: PostgresModelSchema): SQL {
  if (predicate.kind === 'reference') throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Reference filters require document reads.')
  if ('predicates' in predicate) {
    if (!predicate.predicates.length) throw new OperationError('DATABASE_OPERATION_ERROR', 'Empty record authorization predicate.')
    return sql`(${sql.join(predicate.predicates.map(child => trashRecordPredicateExpression(child, model)), sql.raw(predicate.kind === 'and' ? ' AND ' : ' OR '))})`
  }
  const fieldPath = predicate.path.join('.')
  const table = predicate.localized ? model.localized : model.document
  if (!table) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized record conditions require localized storage.')
  const column = !predicate.localized && predicate.path.length === 1 && predicate.path[0] === 'id'
    ? 'id'
    : !predicate.localized && predicate.path.length === 1 && predicate.path[0] === 'createdAt'
      ? 'created_at'
      : !predicate.localized && predicate.path.length === 1 && predicate.path[0] === 'updatedAt'
        ? 'updated_at'
        : table.columns.find(candidate => candidate.fieldPath?.join('.') === fieldPath)?.name
  if (!column) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization field "${fieldPath}".`)
  return protectedCondition(model, predicate, predicate.localized ? 'localized_candidate' : 'candidate') ??
    filterConditionSql(sql`${sql.identifier(predicate.localized ? 'localized_candidate' : 'candidate')}.${sql.identifier(column)}`, predicate.operator, predicate.value)
}

export function postgresDocuments(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, atomic: RunAtomic,
  localization: LocalizationDatabaseOperations, domains: DocumentDomains): DatabaseOperations & Pick<DatabaseConnectionContext, 'media'> {
  const hasUploads = [...models.values()].some(entry => entry.model.upload)
  const media = hasUploads ? domains.media(executor, extractData) : undefined
  return {
    ...(media ? { media: media.operations } : {}),
    leases: fieldLeases(executor),
    async lockDraftKey(key) {
      const result = await executor.execute(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`content-draft-key/${key}`}, 0)) AS acquired`)
      if (!firstRow(result)?.acquired) throw new OperationError('UNIQUE_CONFLICT', 'Another edit is reserving this value. Review the current document and retry.')
    },
    integrity: {
      async lockModelReferences(model, exclusive) {
        const key = `tbd-content-reference-index/${model}`
        const query = exclusive
          ? sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired`
          : sql`SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${key}, 0)) AS acquired`
        if (!firstRow(await executor.execute(query))?.acquired) {
          throw new OperationError('REFERENCE_BUSY', 'Reference indexing or a related model change is in progress. Try again.')
        }
      },
      async replaceReferences(input: { model: string; id: string; references: readonly ContentReferenceIndexRecord[] }) {
        if (!input.references.length) {
          await executor.execute(sql`DELETE FROM public.content_reference_index WHERE source_model=${input.model} AND source_id=${input.id}`)
          return
        }
        const payload = JSON.stringify(input.references.map((reference, ordinal) => ({
          ordinal,
          source_model: input.model, source_id: input.id,
          target_model: reference.targetModel, target_id: reference.targetId,
          path: reference.path, kind: reference.kind, weak: reference.weak,
          stage: reference.stage, scope: reference.scope, locale: reference.locale,
          media_kind: reference.mediaKind ?? null, trashed: reference.trashed,
        })))
        // A source mutation owns its projection. Keep unchanged rows and all three index entries intact.
        await executor.execute(sql`WITH desired AS (
          SELECT DISTINCT ON (target_model,target_id,path,kind,stage,scope,locale)
            source_model,source_id,target_model,target_id,path,kind,weak,stage,scope,locale,media_kind,trashed
          FROM jsonb_to_recordset(${payload}::jsonb) AS refs(
            source_model text,source_id text,target_model text,target_id text,path text,kind text,weak boolean,
            stage text,scope text,locale text,media_kind text,trashed boolean,ordinal integer)
          ORDER BY target_model,target_id,path,kind,stage,scope,locale,ordinal
        ), removed AS (
          DELETE FROM public.content_reference_index AS old
          WHERE old.source_model=${input.model} AND old.source_id=${input.id}
            AND NOT EXISTS (SELECT FROM desired d WHERE
              (d.target_model,d.target_id,d.path,d.kind,d.stage,d.scope,d.locale) =
              (old.target_model,old.target_id,old.path,old.kind,old.stage,old.scope,old.locale))
        )
        INSERT INTO public.content_reference_index AS stored
          (source_model,source_id,target_model,target_id,path,kind,weak,stage,scope,locale,media_kind,trashed)
          SELECT * FROM desired
          ON CONFLICT (source_model,source_id,target_model,target_id,path,kind,stage,scope,locale)
          DO UPDATE SET weak=excluded.weak, media_kind=excluded.media_kind, trashed=excluded.trashed
          WHERE (stored.weak,stored.media_kind,stored.trashed)
            IS DISTINCT FROM (excluded.weak,excluded.media_kind,excluded.trashed)`)
      },
      async clearModelReferences(model: string) {
        await executor.execute(sql`DELETE FROM public.content_reference_index WHERE source_model=${model}`)
        await executor.execute(sql`DELETE FROM public.content_reference_index_state WHERE model=${model}`)
      },
      async referenceIndexReady(model: string, fingerprint: string) {
        const row = firstRow(await executor.execute(sql`SELECT fingerprint FROM public.content_reference_index_state WHERE model=${model}`))
        return row?.fingerprint === fingerprint
      },
      async markReferenceIndexReady(model: string, fingerprint: string) {
        await executor.execute(sql`INSERT INTO public.content_reference_index_state (model,fingerprint,indexed_at)
          VALUES (${model},${fingerprint},clock_timestamp()) ON CONFLICT (model) DO UPDATE
          SET fingerprint=EXCLUDED.fingerprint,indexed_at=EXCLUDED.indexed_at`)
      },
      async incomingReferences(input: { sourceModel?: string; targetModel: string; targetId: string; stage?: 'draft' | 'published'; locale?: string; includeTrash?: boolean; limit: number }) {
        const source = input.sourceModel ? sql`AND source_model=${input.sourceModel}` : sql``
        const stage = input.stage ? sql`AND stage=${input.stage}` : sql``
        const locale = input.locale ? sql`AND (locale='' OR locale=${input.locale})` : sql``
        const trash = input.includeTrash ? sql`` : sql`AND trashed=false`
        const rows = rowsOf(await executor.execute(sql`SELECT source_model,source_id,target_model,target_id,path,kind,weak,stage,scope,locale,media_kind,trashed
          FROM public.content_reference_index WHERE target_model=${input.targetModel} AND target_id=${input.targetId}
          ${source} ${stage} ${locale} ${trash} ORDER BY source_model,source_id,stage,scope,locale,path,kind LIMIT ${input.limit}`))
        return rows.map(row => ({
          model: String(row.source_model), id: String(row.source_id), targetModel: String(row.target_model), targetId: String(row.target_id),
          path: String(row.path), kind: String(row.kind) as ContentReferenceIndexRecord['kind'], weak: row.weak === true,
          stage: String(row.stage) as ContentReferenceIndexRecord['stage'], scope: String(row.scope) as ContentReferenceIndexRecord['scope'],
          locale: String(row.locale), ...(typeof row.media_kind === 'string' ? { mediaKind: row.media_kind as NonNullable<ContentReferenceIndexRecord['mediaKind']> } : {}),
          trashed: row.trashed === true,
        }))
      },
      async lockTargets(model, ids) {
        const prefix = `tbd-content-integrity/${model}/`
        const result = await executor.execute(sql`SELECT bool_and(pg_try_advisory_xact_lock_shared(
          hashtextextended(${prefix}::text || target.id, 0))) AS acquired
          FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) AS target(id)`)
        if (!firstRow(result)?.acquired) {
          throw new OperationError('REFERENCE_BUSY', 'A related document operation is in progress. Review the current state and try again.')
        }
      },
      async lock(input, exclusive) {
        // Keep the lock namespace consistent with other running versions.
        const key = `tbd-content-integrity/${input.model}/${input.id}`
        const query = exclusive
          ? sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired`
          : sql`SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${key}, 0)) AS acquired`
        if (!firstRow(await executor.execute(query))?.acquired) {
          throw new OperationError('REFERENCE_BUSY', 'A related document operation is in progress. Review the current state and try again.')
        }
      },
      async pageIds(input) {
        const model = getModel(models, input.model)
        const after = input.after ? sql`AND p.id > ${input.after}` : sql``
        const rows = rowsOf(await executor.execute(sql`SELECT p.id FROM ${sql.identifier(model.document.name)} p
          WHERE ${input.includeTrash ? sql`TRUE` : activeContent(input.model, sql`p.id`)} ${after} ORDER BY p.id LIMIT ${input.limit}`))
        return rows.map(row => String(row.id))
      },
      async listTrash(input) {
        const conditions: SQL[] = [sql`TRUE`]
        if (input.model) conditions.push(sql`model = ${input.model}`)
        if (input.id) conditions.push(sql`document_id = ${input.id}`)
        for (const access of input.recordWhereByModel ?? []) {
          if (access.deny) {
            conditions.push(sql`model <> ${access.model}`)
            continue
          }
          if (!access.where) continue
          const source = models.get(access.model)
          if (!source) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization model "${access.model}".`)
          conditions.push(sql`(model <> ${access.model} OR EXISTS (
            SELECT 1 FROM ${documentSource(source)} candidate
            WHERE candidate.id = content_trash.document_id AND ${trashRecordPredicateSql(access.where, source)}))`)
        }
        if (input.query) {
          const term = input.query
          const matches = [sql`strpos(lower(document_id), lower(${term})) > 0`]
          for (const source of models.values()) {
            if (source.model.upload || source.model.singleton || input.model && input.model !== source.model.id) continue
            const field = source.model.fields.find(candidate => ['title', 'name', 'label'].includes(candidate.name) && candidate.dataType === 'string' && !candidate.encrypted && candidate.trackChanges)
            const table = field?.localized ? source.localized : source.document
            const column = table?.columns.find(candidate => candidate.fieldPath?.length === 1 && candidate.fieldPath[0] === field?.name)
            if (!table || !column) continue
            matches.push(sql`(content_trash.model = ${source.model.id} AND EXISTS (
              SELECT 1 FROM ${field?.localized ? localizedSource(source) : documentSource(source)} candidate
              WHERE candidate.${sql.identifier(field?.localized ? 'parent_id' : 'id')} = content_trash.document_id
              AND strpos(lower(candidate.${sql.identifier(column.name)}), lower(${term})) > 0))`)
          }
          conditions.push(sql`(${sql.join(matches, sql` OR `)})`)
        }
        const where = sql.join(conditions, sql` AND `)
        const { rows, pagination } = await databaseWindow(executor, {
          ...historyWindow(input), select: sql`model, document_id, trashed_at, actor_id`,
          from: sql`FROM public.content_trash WHERE ${where}`,
          order: [{ expression: sql`trashed_at`, direction: 'desc' }, { expression: sql`model`, direction: 'asc' }, { expression: sql`document_id`, direction: 'asc' }],
        })
        const entries: StoredTrashEntry[] = rows.map(row => ({
          model: String(row.model), id: String(row.document_id), trashedAt: timestampValue(row.trashed_at),
          ...(typeof row.actor_id === 'string' ? { actorId: row.actor_id } : {}),
        }))
        return { entries, pagination, total: pagination && pagination.total ? pagination.total.items : entries.length }
      },
      async markTrash(input) {
        await executor.execute(sql`INSERT INTO public.content_trash (model, document_id, trashed_at, actor_id)
          VALUES (${input.model}, ${input.id}, ${input.trashedAt}, ${input.actorId ?? null})`)
      },
      async clearTrash(input) {
        await executor.execute(sql`DELETE FROM public.content_trash WHERE model = ${input.model} AND document_id = ${input.id}`)
      },
      permanentDeletion: {
        async wasDeleted(input) {
          return !!firstRow(await executor.execute(sql`SELECT 1 FROM public.operation_logs
            WHERE resource_type = 'document' AND resource_model = ${input.model} AND resource_id = ${input.id}
              AND action = 'content.purge' LIMIT 1`))
        },
        async ownedHistory(input) {
          const model = getModel(models, input.model)
          const revisions = model.revisionTable ? sql`SELECT count(*)::int FROM ${sql.identifier(model.revisionTable)}
            WHERE document_id = ${input.id}` : sql`SELECT 0`
          const checkpoints = model.revisionTable ? sql`SELECT count(*)::int FROM (
            SELECT DISTINCT ON (log.resource_id) log.changes FROM public.operation_logs log
            JOIN ${sql.identifier(model.revisionTable)} revision ON revision.id = log.resource_id
            WHERE revision.document_id = ${input.id} AND log.resource_type = 'revision-checkpoint'
              AND log.resource_model = ${input.model} AND log.action = 'revision.checkpoint'
            ORDER BY log.resource_id, log.created_at DESC, log.id DESC
          ) latest WHERE jsonb_typeof(latest.changes -> 0 -> 'name') = 'string'` : sql`SELECT 0`
          const row = firstRow(await executor.execute(sql`SELECT (${revisions}) AS revisions, (${checkpoints}) AS checkpoints,
            ${domains.commentCounts(input)}`))
          if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', 'Could not count document-owned history.')
          return { revisions: Number(row.revisions), checkpoints: Number(row.checkpoints), threads: Number(row.threads), comments: Number(row.comments) }
        },
        async activePublicationRisk(input) {
          const row = firstRow(await executor.execute(sql`SELECT (${releaseUsesDocument(input)} OR ${pendingPublicationUsesDocument(input)}) AS used,
            ${releaseHasUnknownRevisionPins([...models.keys()])} AS unknown_revision_pins`))
          if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', 'Could not evaluate active publication targets.')
          return { usesDocument: row.used === true, unknownRevisionPins: row.unknown_revision_pins === true }
        },
        async revisionPage(input) {
          const table = getModel(models, input.model).revisionTable
          if (!table) return []
          const after = input.after ? sql`AND id > ${input.after}` : sql``
          const exclude = input.excludeDocument ? sql`AND document_id <> ${input.excludeDocument}` : sql``
          const result = await executor.execute(sql`SELECT revision.*, ${domains.releaseUsesRevision(sql`revision.id`)} AS active_release_pin
            FROM (SELECT * FROM ${sql.identifier(table)} WHERE TRUE ${after} ${exclude}
              ORDER BY id LIMIT ${input.limit}) revision ORDER BY revision.id`)
          return rowsOf(result).map(row => ({
            ...revisionRow(getModel(models, input.model), { ...row, model: input.model }),
            activeReleasePin: row.active_release_pin === true,
          }))
        },
        async removeEditorialData(input) {
          const table = getModel(models, input.model).revisionTable
          // Keep operation evidence. Redact the deleted document's editorial payloads and revision pointers.
          await executor.execute(sql`UPDATE public.operation_logs SET changes = '[]'::jsonb, revision_references = ARRAY[]::text[]
            WHERE resource_model = ${input.model} AND resource_id = ${input.id}
              AND resource_type IN ('document', 'translation-review')`)
          if (table) {
            const revisionIds = sql`SELECT id FROM ${sql.identifier(table)} WHERE document_id = ${input.id}`
            await executor.execute(sql`UPDATE public.operation_logs SET changes = '[]'::jsonb, revision_references = ARRAY[]::text[]
              WHERE resource_model = ${input.model} AND resource_type = 'revision-checkpoint' AND resource_id IN (${revisionIds})`)
            // Other activity rows can retain their own payloads, with deleted revision IDs removed.
            await executor.execute(sql`UPDATE public.operation_logs log SET revision_references = ARRAY(
              SELECT item.id FROM unnest(log.revision_references) WITH ORDINALITY AS item(id, position)
              WHERE item.id NOT IN (${revisionIds}) ORDER BY item.position)
              WHERE log.revision_references && ARRAY(${revisionIds})`)
          }
          await domains.purgeComments(executor, input)
          await media?.purgeReferences(input)
        },
      },
      async readTrashed(input) {
        const model = getModel(models, input.model)
        const [record] = await readLifecycleStage(executor, model, [input.id], 'draft', 'trash')
        return record?.document ? { id: record.id, working: record.document, locales: [...record.locales].map(([locale, working]) => ({ locale, working })) } : null
      },
    },
    async createDocument(input) {
      return safeOperation('create document', () => atomic(async transaction => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const row = await insertDocument(domains, transaction, models, model, model.document, 'document', input.id, undefined, undefined, input.data)
        return storedDocument(transaction, input.model, model, model.document, row)
      }))
    },
    async getDocument(input) {
      return safeOperation('read document', async () => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const row = firstRow(await executor.execute(sql`SELECT p.* FROM ${documentSource(model, undefined, input.stage)} p WHERE p.id = ${input.id} AND ${activeContent(input.model, sql`p.id`)} LIMIT 1`))
        return row ? storedDocument(executor, input.model, model, model.document, row) : null
      })
    },
    async lockDocument(input) {
      await safeOperation('lock document for authorization', async () => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        await executor.execute(sql`SELECT id FROM ${sql.identifier(model.document.name)} WHERE id = ${input.id} FOR UPDATE`)
      })
    },
    async updateDocument(input) {
      return safeOperation('update document', () => atomic(async transaction => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const row = await updateDocument(domains, transaction, models, model, model.document, 'document', input.id, undefined, input.data, undefined, input.current)
        return storedDocument(transaction, input.model, model, model.document, row)
      }))
    },
    async createLocalizedDocument(input) {
      return safeOperation('create localized document', () => atomic(async transaction => {
        assertTypeId(input.id, 'loc')
        assertTypeId(input.parentId, 'doc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        const registry = domains.localization(transaction)
        await assertLocaleAllowed(registry, model.model, input.locale)
        const row = await insertDocument(domains, transaction, models, model, table, 'localized', input.id, input.parentId, input.locale, input.data)
        return storedLocalized(transaction, input.model, model, table, row)
      }))
    },
    async getLocalizedDocument(input) {
      return safeOperation('read localized document', async () => {
        assertTypeId(input.id, 'loc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        assertModelLocaleAllowed(model.model, await localization.read(), input.locale)
        const row = firstRow(await executor.execute(sql`SELECT * FROM ${localizedSource(model)} WHERE id = ${input.id} AND locale = ${input.locale}`))
        return row ? storedLocalized(executor, input.model, model, table, row) : null
      })
    },
    async updateLocalizedDocument(input) {
      return safeOperation('update localized document', () => atomic(async transaction => {
        assertTypeId(input.id, 'loc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        const registry = domains.localization(transaction)
        await assertLocaleAllowed(registry, model.model, input.locale)
        const row = await updateDocument(domains, transaction, models, model, table, 'localized', input.id, input.locale, input.data, undefined, input.current)
        return storedLocalized(transaction, input.model, model, table, row)
      }))
    },
    async getDocumentWithLocale(input) {
      return safeOperation('read localized document', async () => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        getLocalizedTable(model)
        assertModelLocaleAllowed(model.model, await localization.read(), input.locale)
        return readDocumentWithLocale(executor, model, input.id, input.locale, input.stage)
      })
    },
    async getSingleton(input) {
      return safeOperation('read singleton', async () => {
        const model = getModel(models, input.model)
        if (!model.model.singleton) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" is not a singleton.`)
        // Shared singleton mutations need the parent independently of translation availability.
        if (model.localized && input.locale !== undefined) {
          const locale = input.locale
          assertModelLocaleAllowed(model.model, await localization.read(), locale)
          const row = firstRow(await executor.execute(singletonSelect(model, true, locale, input.stage)))
          if (!row) return null
          const parent = asRow(row.parent_row)
          const localized = row.locale_row === null ? undefined : asRow(row.locale_row)
          return await storedResult(executor, input.model, model, parent, localized)
        }
        if (input.locale !== undefined) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" does not use localization.`)
        const row = firstRow(await executor.execute(singletonSelect(model, false, undefined, input.stage)))
        if (!row) return null
        return { document: await storedDocument(executor, input.model, model, model.document, asRow(row.parent_row)) }
      })
    },
    async validatePreview(id, rows) {
      const model = getModel(models, id)
      if (!model.revisionTable) return false
      const translation = model.localized ? sql`JOIN ${sql.identifier(model.localized.name)} l ON l.parent_id = p.id AND l.locale = m.locale` : sql``
      const published = model.localized ? sql`l.published_at` : sql`p.published_at`
      const result = firstRow(await executor.execute(sql`
        SELECT count(*)::int AS valid FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS m(id text, locale text, revision text, publish boolean, shared boolean, version integer)
        JOIN ${sql.identifier(model.document.name)} p ON p.id = m.id AND p.version = m.version
        ${translation}
        WHERE ${activeContent(id, sql`p.id`)}
          AND (m.publish OR ${published} IS NOT NULL)
          AND (m.revision IS NULL OR EXISTS (SELECT 1 FROM ${sql.identifier(model.revisionTable)} v
            WHERE v.document_id = p.id AND v.id = m.revision AND v.version <= m.version AND v.locale IS NOT DISTINCT FROM m.locale
            AND v.operation <> 'unpublish' AND v.snapshot IS NOT NULL))`))
      return result?.valid === rows.length
    },
    async previewCampaign(id) {
      const rows = rowsOf(await executor.execute(sql`
        SELECT m.id, m.model, m.document_id, m.scope, m.locale, m.version, c.author, c.snapshot
        FROM public.cms_release_member m JOIN public.cms_release_checkpoint c
          ON c.member_id = m.id AND c.version = m.version
        WHERE m.release_id = ${id}::uuid AND NOT m.discarded
          AND (c.snapshot->>'source' <> 'checkpoint' OR EXISTS (
            SELECT 1 FROM public.cms_release_member parent JOIN public.cms_release_checkpoint source
              ON source.member_id = parent.id AND source.version = (c.snapshot->>'sourceVersion')::integer
            WHERE parent.id = (c.snapshot->>'sourceId')::uuid AND parent.release_id = (c.snapshot->>'sourceReleaseId')::uuid
              AND parent.model = m.model AND parent.document_id = m.document_id AND parent.scope = m.scope AND parent.locale = m.locale))
        ORDER BY m.id LIMIT 101`))
      return rows.map(row => ({ id: String(row.id), releaseId: id, model: String(row.model),
        documentId: String(row.document_id), scope: row.scope as import('../publication/persistence.js').CampaignMember['scope'],
        locale: String(row.locale), version: Number(row.version), author: String(row.author),
        snapshot: row.snapshot as import('../publication/persistence.js').CampaignMember['snapshot'] }))
    },
    async previewSchedules(at) {
      return postgresPublicationSchedules(query => executor.execute(query)).listRange({
        from: new Date(0).toISOString(), to: new Date(Date.parse(at) + 1).toISOString(), limit: 1000,
      })
    },
    async previewManifest(id) {
      return postgresContentReleases(query => executor.execute(query)).get(id)
    },
    async scheduleFindings(model, ids) {
      const table = sql.identifier(getModel(models, model).document.name)
      const rows = rowsOf(await executor.execute(sql`
        SELECT DISTINCT s.document_id, s.status, s.locales
        FROM public.cms_publication_schedule s JOIN ${table} p ON p.id = s.document_id
        WHERE s.model = ${model} AND s.document_id = ANY(${textArray(ids)})
          AND (s.status IN ('failed', 'conflict') OR (s.status = 'scheduled' AND p.version <> s.expected_version))
          AND NOT EXISTS (SELECT 1 FROM public.cms_publication_schedule newer WHERE newer.document_id = s.document_id
            AND newer.model = s.model AND newer.action = s.action AND newer.locales = s.locales AND newer.created_at > s.created_at)
        LIMIT 201`))
      if (rows.length > 200) throw new OperationError('QUERY_VALIDATION_ERROR', 'Narrow the schedule inspection.')
      return rows.map(row => ({ id: String(row.document_id), status: String(row.status),
        locales: Array.isArray(row.locales) ? row.locales.map(String) : [] }))
    },
    async findDocuments(input) {
      return safeOperation('find documents', async () => {
        const model = getModel(models, input.model)
        if (!model.localized) return findDocuments(executor, models, [], input)
        if (!input.locale) throw new OperationError('DATABASE_OPERATION_ERROR', `Collection "${input.model}" requires a locale.`)
        const state = await localization.read()
        assertModelLocaleAllowed(model.model, state, input.locale)
        return findDocuments(executor, models, effectiveModelLocales(model.model, state), input)
      })
    },
    async getTranslationCounts(input) {
      return safeOperation('read translation counts', async () => {
        const model = getModel(models, input.model)
        getLocalizedTable(model)
        const state = await localization.read()
        const locales = effectiveModelLocales(model.model, state)
        if (input.ids.length === 0 || locales.length === 0) return []
        for (const id of input.ids) assertTypeId(id, 'doc')
        const parentIds = sql.join(input.ids.map(id => sql`${id}`), sql`, `)
        const activeLocales = sql.join(locales.map(locale => sql`${locale}`), sql`, `)
        const result = await executor.execute(sql`SELECT ${sql.identifier('parent_id')}, count(*)::int AS translation_count FROM ${localizedSource(model, input.stage)} WHERE ${sql.identifier('parent_id')} IN (${parentIds}) AND ${sql.identifier('locale')} IN (${activeLocales}) AND ${activeContent(input.model, sql`parent_id`)} GROUP BY ${sql.identifier('parent_id')}`)
        return rowsOf(result).map(row => ({ id: String(row.parent_id), count: Number(row.translation_count) }))
      })
    },
    async getTranslations(input) {
      return safeOperation('read translations', async () => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        getLocalizedTable(model)
        const state = await localization.read()
        const locales = effectiveModelLocales(model.model, state)
        if (locales.length === 0) return { id: input.id, locales: [] }
        const activeLocales = sql.join(locales.map(locale => sql`${locale}`), sql`, `)
        const result = await executor.execute(sql`SELECT ${sql.identifier('locale')}, ${sql.identifier('id')} FROM ${localizedSource(model, input.stage)} WHERE ${sql.identifier('parent_id')} = ${input.id} AND ${sql.identifier('locale')} IN (${activeLocales}) AND ${activeContent(input.model, sql`parent_id`)} ORDER BY ${sql.identifier('locale')}`)
        return { id: input.id, locales: rowsOf(result).map(row => ({ locale: String(row.locale), localeId: String(row.id) })) }
      })
    },
    async getLifecycleSnapshots(input) {
      return safeOperation('read lifecycle metadata', async () => {
        const model = getModel(models, input.model)
        for (const id of input.ids) assertTypeId(id, 'doc')
        const ids = [...new Set(input.ids)]
        if (ids.length === 0) return []
        const mode = input.includeTrash ? 'all' : 'active'
        // Single-document and list decoration already have the authorized working
        // rows for their selected locale. Never reread a newer version to label them.
        const working: readonly LifecycleStageSnapshot[] = input.selectedWorking
          ? input.selectedWorking.map(({ document, localeDocument }) => ({
              id: document.id, document, locales: new Map(localeDocument ? [[localeDocument.locale, localeDocument]] : []),
            }))
          : await readLifecycleStage(executor, model, ids, 'draft', mode, input.locale)
        const published = model.model.publishing ? await readLifecycleStage(executor, model, ids, 'published', mode) : []
        const byId = new Map<string, { working?: LifecycleStageSnapshot; published?: LifecycleStageSnapshot }>()
        for (const item of working) byId.set(item.id, { working: item })
        for (const item of published) {
          const current = byId.get(item.id) ?? {}
          byId.set(item.id, { ...current, published: item })
        }
        return [...byId].map(([id, state]) => ({
          id,
          ...(state.working?.trashed ? { trashed: true } : {}),
          ...(state.working?.document ? { working: state.working.document } : {}),
          ...(state.published?.document ? { published: state.published.document } : {}),
          locales: [...new Set([...(state.working?.locales.keys() ?? []), ...(state.published?.locales.keys() ?? [])])].sort().map(locale => ({
            locale,
            ...(state.working?.locales.get(locale) ? { working: state.working.locales.get(locale)! } : {}),
            ...(state.published?.locales.get(locale) ? { published: state.published.locales.get(locale)! } : {}),
          })),
        }))
      })
    },
    async deleteDocument(input) {
      return safeOperation('delete document', () => atomic(async transaction => {
        assertTypeId(input.id, 'doc')
        const model = getModel(models, input.model)
        const result = await transaction.execute(sql`WITH released AS (
          DELETE FROM public.field_leases WHERE model = ${input.model} AND document_id = ${input.id}
        ), removed AS (
          DELETE FROM public.edit_evidence WHERE model = ${input.model} AND document_id = ${input.id}
        ) DELETE FROM ${sql.identifier(model.document.name)} WHERE ${sql.identifier('id')} = ${input.id} RETURNING ${sql.identifier('id')}`)
        const deleted = rowsOf(result).length > 0
        // A separate statement sees assignments committed while DELETE waited on the parent row.
        if (deleted) await transaction.execute(sql`DELETE FROM public.aonida_tag_assignments WHERE model=${input.model} AND document_id=${input.id}`)
        if (deleted) await domains.removeRankings(transaction, input, !!model.model.orderable, [...models.values()].some(entry => entry.model.orderable))
        return deleted
      }))
    },
    async deleteLocalizedDocument(input) {
      return safeOperation('delete localized document', () => atomic(async transaction => {
        assertTypeId(input.parentId, 'doc')
        const model = getModel(models, input.model)
        const table = getLocalizedTable(model)
        const registry = domains.localization(transaction)
        await registry.lockLocale(input.locale, false)
        await assertLocale(registry, input.locale)
        const result = await transaction.execute(sql`DELETE FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('parent_id')} = ${input.parentId} AND ${sql.identifier('locale')} = ${input.locale} RETURNING ${sql.identifier('id')}`)
        const deleted = rowsOf(result).length > 0
        if (deleted && model.model.orderable) await domains.removeLocaleRanking(transaction, input)
        return deleted
      }))
    },
    async lockLifecycleDocument(input) {
      return safeOperation('lock lifecycle document', async () => {
        const model = getModel(models, input.model)
        const row = firstRow(await executor.execute(sql`SELECT ${sql.identifier('version')} FROM ${sql.identifier(model.document.name)} WHERE ${sql.identifier('id')} = ${input.id} AND ${activeContent(input.model, sql`id`)} FOR UPDATE`))
        if (!row) throw new OperationError('OPERATION_NOT_FOUND', `Document "${input.id}" does not exist in model "${input.model}".`)
        return Number(row.version)
      })
    },
    async canMergeEdit(input) {
      const row = firstRow(await executor.execute(sql`SELECT 1 FROM public.edit_evidence e
        WHERE model = ${input.model} AND document_id = ${input.id}
          AND base_version <= ${input.base} AND version = ${input.version}
          AND NOT EXISTS (SELECT FROM unnest(${textArray(input.paths)}) AS touched(path)
            WHERE (e.paths ->> touched.path)::integer > ${input.base})`))
      return Boolean(row)
    },
    async advanceLifecycleVersion(input) {
      return safeOperation('advance lifecycle version', async () => {
        const model = getModel(models, input.model)
        const advance = sql`UPDATE ${sql.identifier(model.document.name)} SET updated_at = clock_timestamp(), ${sql.identifier('version')} = ${sql.identifier('version')} + 1 WHERE ${sql.identifier('id')} = ${input.id} AND ${sql.identifier('version')} = ${input.expectedVersion} AND ${activeContent(input.model, sql`id`)} RETURNING ${sql.identifier('version')}`
        // The parent lock serializes updates. A gap resets the oldest provable base.
        const row = firstRow(await executor.execute(input.paths?.length ? sql`WITH advanced AS (${advance})
          INSERT INTO public.edit_evidence AS e (model, document_id, base_version, version, paths)
          SELECT ${input.model}, ${input.id}, ${input.expectedVersion}, version,
            (SELECT jsonb_object_agg(path, advanced.version) FROM unnest(${textArray(input.paths)}) AS p(path))
          FROM advanced
          ON CONFLICT (model, document_id) DO UPDATE SET
            base_version = CASE WHEN e.version = excluded.base_version THEN e.base_version ELSE excluded.base_version END,
            version = excluded.version,
            paths = CASE WHEN e.version = excluded.base_version THEN e.paths || excluded.paths ELSE excluded.paths END
          RETURNING version` : advance))
        if (!row) throw new OperationError('CONCURRENCY_CONFLICT', `Document "${input.id}" has changed since version ${input.expectedVersion}.`)
        return Number(row.version)
      })
    },
    async publicationDraft(input) {
      return safeOperation('load publication base', async () => {
        const name = getModel(models, input.model).revisionTable
        if (!name) throw new OperationError('PUBLISHING_DISABLED', 'This model has no revisions.')
        const table = sql.identifier(name)
        const row = firstRow(await executor.execute(sql`SELECT d.snapshot AS draft, ${getModel(models, input.model).model.lifecycle.revisions ? sql`b.snapshot` : sql`d.base_snapshot`} AS base
          FROM ${table} d LEFT JOIN ${table} b ON b.document_id = d.document_id
            AND b.locale IS NOT DISTINCT FROM d.locale AND b.version = d.base_version AND b.operation = 'publish'
          WHERE d.document_id = ${input.id} AND d.status = 'draft' AND d.base_version > 0
            AND ${input.locale ? sql`d.locale = ${input.locale}` : sql`d.locale IS NULL`}`))
        if (!row) return null
        const base = normalizeReturnedValue(transformSnapshot(getModel(models, input.model), input.id, input.locale, row.base, 'open'))
        const draft = normalizeReturnedValue(transformSnapshot(getModel(models, input.model), input.id, input.locale, row.draft, 'open'))
        if (!isRecord(base) || !isRecord(draft)) throw new OperationError('CONCURRENCY_CONFLICT', 'The original publication is unavailable.')
        return { base, draft }
      })
    },
    async writePublishedState(input) {
      return safeOperation('write published state', () => atomic(async transaction => {
        const model = getModel(models, input.model)
        if (!model.model.publishing) throw new OperationError('PUBLISHING_DISABLED', `Publishing is not enabled for model "${input.model}".`)
        const registry = domains.localization(transaction)
        if (model.localized) {
          await registry.lockConfiguration(false)
          await registry.lockModelLocalePolicy(model.model.id, false)
        }
        assertTypeId(input.id, 'doc')
        if (input.includeShared) {
          await updateDocument(domains, transaction, models, model, model.document, 'document', input.id, undefined, input.shared, input.publishedAt)
        }
        if (input.locale) {
          await assertLocaleAllowed(registry, model.model, input.locale)
          if (!input.localeId || !input.localized || !model.localized) throw new OperationError('DATABASE_OPERATION_ERROR', 'Localized publication requires a translation.')
          await updateDocument(domains, transaction, models, model, model.localized, 'localized', input.localeId, input.locale, input.localized, input.publishedAt)
        }
      }))
    },
    async deletePublishedLocale(input) {
      return safeOperation('withdraw publication', () => atomic(async transaction => {
        const model = getModel(models, input.model)
        if (!model.model.publishing) throw new OperationError('PUBLISHING_DISABLED', 'Publishing is disabled.')
        const clear = (table: PhysicalTable) => sql.join([sql`published_at = NULL`, ...table.columns.filter(column => column.fieldPath)
          .map(column => sql`${sql.identifier(column.name)} = NULL`)], sql`, `)
        const clearPairs = async (table: PhysicalTable, id: string) => {
          for (const relation of model.relations) {
            if (relation.sourceTable === table.name) await transaction.execute(sql`DELETE FROM ${sql.identifier(relation.name)} WHERE source_id = ${id}`)
          }
        }
        if (input.locale && model.localized) {
          const registry = domains.localization(transaction)
          await registry.lockLocale(input.locale, false)
          await assertLocale(registry, input.locale)
          const table = sql.identifier(model.localized.name)
          const changed = await transaction.execute(sql`UPDATE ${table} SET ${clear(model.localized)}
            WHERE parent_id = ${input.id} AND locale = ${input.locale} AND published_at IS NOT NULL RETURNING id`)
          if (!rowsOf(changed).length) return false
          await clearPairs(model.localized, String(firstRow(changed)!.id))
          if (firstRow(await transaction.execute(sql`SELECT 1 FROM ${table} WHERE parent_id = ${input.id} AND published_at IS NOT NULL LIMIT 1`))) return true
        }
        const changed = await transaction.execute(sql`UPDATE ${sql.identifier(model.document.name)}
          SET ${clear(model.document)} WHERE id = ${input.id} AND published_at IS NOT NULL RETURNING id`)
        if (rowsOf(changed).length) await clearPairs(model.document, input.id)
        return rowsOf(changed).length > 0
      }))
    },
    async listPublishedLocales(input) {
      return safeOperation('list published locales', async () => {
        const model = getModel(models, input.model)
        if (!model.model.publishing) return []
        if (!model.localized) return firstRow(await executor.execute(sql`SELECT 1 FROM ${documentSource(model, undefined, 'published')} p WHERE id = ${input.id}`)) ? [''] : []
        const result = await executor.execute(sql`SELECT locale FROM ${localizedSource(model, 'published')} l WHERE parent_id = ${input.id} ORDER BY locale`)
        return rowsOf(result).map(row => String(row.locale))
      })
    },
    async insertRevision(input) {
      return safeOperation('write revision', () => atomic(async transaction => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) throw new OperationError('PUBLISHING_DISABLED', `Revisions are not enabled for model "${input.model}".`)
        if (input.locale) await assertLocaleAllowed(domains.localization(transaction), model.model, input.locale)
        if (input.status === 'draft') await assertIdentifiersAvailable(transaction, model, input.documentId, input.snapshot)
        const table = sql.identifier(model.revisionTable)
        // The document lock serializes changes. Never rewrite a saved payload or its ID.
        const locale = input.locale ?? null
        // Match the relational reader's null and empty-list semantics even on first save.
        const payload = structuredClone(input.snapshot) as Record<string, JsonValue>
        if (input.status === 'draft' || !model.model.publishing) {
          const fill = (path: readonly string[], fallback: JsonValue) => {
            let value: unknown = payload
            for (const part of path) value = isRecord(value) ? value[part] : undefined
            if (value === undefined) setPath(payload, path, fallback)
          }
          for (const source of [model.document, ...(input.locale && model.localized ? [model.localized] : [])]) {
            for (const column of source.columns) if (column.fieldPath && !column.preservePresence && !column.measurementBase) fill(column.fieldPath, null)
            for (const relation of model.relations) if (relation.sourceTable === source.name) fill(relation.path, [])
          }
        }
        const snapshot = JSON.stringify(transformSnapshot(model, input.documentId, input.locale, payload, 'seal'))
        const identity = sql`document_id = ${input.documentId} AND ${locale ? sql`locale = ${locale}` : sql`locale IS NULL`}`
        if (model.localized && (input.operation === 'createLocale' || !input.locale && input.status === 'draft')) {
          await transaction.execute(sql`DELETE FROM ${table} WHERE document_id = ${input.documentId} AND locale IS NULL AND status = 'draft'`)
        }
        const status = input.operation === 'unpublish' && !firstRow(await transaction.execute(
          sql`SELECT 1 FROM ${table} WHERE ${identity} AND status = 'draft'`)) ? 'draft' : input.status
        let matching = input.operation === 'publish' ? sql`AND snapshot = ${snapshot}::jsonb` : sql``
        if (input.operation === 'publish' && model.protection) {
          const draft = firstRow(await transaction.execute(sql`SELECT id, snapshot FROM ${table} WHERE ${identity} AND status = 'draft' FOR UPDATE`))
          matching = draft && equalContent(transformSnapshot(model, input.documentId, input.locale, draft.snapshot, 'open'), payload)
            ? sql`AND id = ${draft.id}` : sql`AND false`
        }
        const history = model.model.lifecycle.revisions
        const media = hasUploads ? domains.media(transaction, extractData) : undefined
        if (!history) {
          // A draft carries its original comparison value only while it is active.
          if (input.operation === 'unpublish' && status !== 'draft') return
          const removed = rowsOf(await transaction.execute(sql`DELETE FROM ${table}
            WHERE ${identity} AND status = 'draft' ${matching} RETURNING id, base_version, base_snapshot`))
          if (removed.length) await media?.removeRevisionReferences(removed.map(row => String(row.id)))
          if (status !== 'draft') return
          const prior = removed[0]
          const base = prior ? prior.base_snapshot : transformSnapshot(model, input.documentId, input.locale, input.base, 'seal')
          const version = prior ? Number(prior.base_version) : base ? input.version - 1 : 0
          await transaction.execute(sql`INSERT INTO ${table}
            (id, document_id, status, locale, operation, operation_id, version, snapshot, created_at, base_version, base_snapshot)
            VALUES (${input.id}, ${input.documentId}, 'draft', ${locale}, ${input.operation}, ${input.operationId ?? null},
              ${input.version}, ${snapshot}::jsonb, ${input.createdAt}, ${version}, ${base ? JSON.stringify(base) : null}::jsonb)`)
          await media?.insertRevision(input)
          return
        }
        const retired = input.operation === 'unpublish' ? sql`SELECT NULL::integer AS base_version WHERE false`
          : sql`UPDATE ${table} SET status = 'historical' WHERE ${identity} AND status = 'draft' ${matching} RETURNING base_version`
        await transaction.execute(sql`WITH retired AS (${retired})
          INSERT INTO ${table} (id, document_id, status, locale, operation, operation_id, version, snapshot, created_at, base_version)
          SELECT ${input.id}, ${input.documentId}, ${status}, ${locale}, ${input.operation},
            ${input.operationId ?? null}, ${input.version}, ${snapshot}::jsonb, ${input.createdAt},
            CASE WHEN ${status === 'draft'} THEN coalesce((SELECT base_version FROM retired),
              (SELECT max(version) FROM ${table} WHERE ${identity} AND operation = 'publish'), 0) END`)
        if (history.max > 0 || history.maxAge) {
          // Protected rows may exceed the limit. Reconsider them on the next save.
          const candidates = sql`SELECT id FROM ${table} WHERE ${identity} AND status = 'historical'`
          const excess: SQL[] = []
          if (history.max > 0) excess.push(sql`(${candidates}
            ORDER BY version DESC, created_at DESC, id DESC OFFSET ${history.max})`)
          if (history.maxAge) excess.push(sql`(${candidates} AND
            created_at < CURRENT_TIMESTAMP - ${Number(history.maxAge.slice(0, -1))} * INTERVAL '24 hours')`)
          const removed = rowsOf(await transaction.execute(sql`WITH excess AS (
            ${sql.join(excess, sql` UNION `)}
          ) DELETE FROM ${table} old USING excess WHERE old.id = excess.id
            AND NOT (old.operation = 'publish' AND (old.version = (
              SELECT max(version) FROM ${table} WHERE ${identity} AND operation = 'publish'
            ) OR EXISTS (SELECT 1 FROM ${table} WHERE ${identity} AND status = 'draft' AND base_version = old.version)))
            AND NOT ${domains.releaseUsesRevision(sql`old.id`)}
            AND (SELECT changes -> 0 ->> 'name' FROM public.operation_logs
              WHERE resource_type = 'revision-checkpoint' AND resource_model = ${input.model}
                AND resource_id = old.id AND action = 'revision.checkpoint'
              ORDER BY created_at DESC, id DESC LIMIT 1) IS NULL
            RETURNING old.id`))
          if (removed.length) await media?.removeRevisionReferences(removed.map(row => String(row.id)))
        }
        await media?.insertRevision(input)
      }))
    },
    async listRevisions(input) {
      return safeOperation('list revisions', async () => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) throw new OperationError('PUBLISHING_DISABLED', `Revisions are not enabled for model "${input.model}".`)
        const predicates: SQL[] = [sql`${sql.identifier('document_id')} = ${input.id}`]
        if (model.localized) predicates.push(sql`locale IS NOT NULL`)
        if (input.allowedLocales) predicates.push(input.allowedLocales.length
          ? sql`locale IN (${sql.join(input.allowedLocales.map(code => sql`${code}`), sql`, `)})`
          : sql`FALSE`)
        if (input.locale !== undefined) predicates.push(sql`locale = ${input.locale}`)
        if (input.operationId !== undefined) predicates.push(sql`${sql.identifier('operation_id')} = ${input.operationId}`)
        const where = sql.join(predicates, sql` AND `)
        const { rows, pagination } = await databaseWindow(executor, {
          ...historyWindow(input), order: historyOrder,
          select: input.includeSnapshot ? sql`*` : sql`id, document_id, locale, operation, operation_id, version, created_at`,
          from: sql`FROM ${sql.identifier(model.revisionTable)} WHERE ${where}`,
        })
        return { docs: rows.map(row => input.includeSnapshot ? revisionRow(model, { ...row, model: input.model }) : revisionMetadata({ ...row, model: input.model })),
          pagination, totalDocs: pagination && pagination.total ? pagination.total.items : rows.length }
      })
    },
    async getRevision(input) {
      return safeOperation('read revision', async () => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) throw new OperationError('PUBLISHING_DISABLED', `Revisions are not enabled for model "${input.model}".`)
        const row = firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(model.revisionTable)} WHERE ${sql.identifier('document_id')} = ${input.id} AND ${sql.identifier('id')} = ${input.revisionId} LIMIT 1`))
        return row ? revisionRow(model, { ...row, model: input.model }) : null
      })
    },
    async deleteRevisions(input) {
      return safeOperation('delete revisions', async () => {
        const model = getModel(models, input.model)
        if (!model.revisionTable) return
        await executor.execute(sql`DELETE FROM ${sql.identifier(model.revisionTable)} WHERE ${sql.identifier('document_id')} = ${input.id}`)
        await media?.deleteRevisions(input)
      })
    },
    async insertOperationRecord(record: StoredOperationRecord) {
      return safeOperation('write operation history', async () => {
        await executor.execute(sql`INSERT INTO ${sql.identifier('public', 'operation_logs')} (
          ${sql.identifier('id')}, ${sql.identifier('operation_id')}, ${sql.identifier('correlation_id')},
          ${sql.identifier('action')}, ${sql.identifier('actor_type')}, ${sql.identifier('actor_id')},
          ${sql.identifier('source')}, ${sql.identifier('resource_type')}, ${sql.identifier('resource_model')},
          ${sql.identifier('resource_id')}, ${sql.identifier('locale')}, ${sql.identifier('scope')},
          ${sql.identifier('version_before')}, ${sql.identifier('version_after')}, ${sql.identifier('changed_fields')},
          ${sql.identifier('changes')}, ${sql.identifier('revision_references')}, ${sql.identifier('created_at')}
        ) VALUES (
          ${record.id}, ${record.operationId}, ${record.correlationId ?? record.operationId},
          ${record.action}, ${record.actorType}, ${record.actorId ?? null}, ${record.source},
          ${record.resourceType}, ${record.resourceModel ?? null}, ${record.resourceId}, ${record.locale ?? null},
          ${record.scope ?? null}, ${record.versionBefore ?? null}, ${record.versionAfter ?? null},
          ${textArray(record.changedFields)}, ${JSON.stringify(record.changes)}::jsonb, ${textArray(record.revisionReferences)}, ${record.createdAt}
        ) ON CONFLICT DO NOTHING`)
      })
    },
    async listOperationRecords(input: OperationRecordQuery) {
      return safeOperation('list operation history', async () => {
        const predicates: SQL[] = [sql`TRUE`]
        if (input.operationId) predicates.push(sql`${sql.identifier('operation_id')} = ${input.operationId}`)
        if (input.operationIds?.length) predicates.push(sql`${sql.identifier('operation_id')} IN (${sql.join(input.operationIds.map(id => sql`${id}`), sql`, `)})`)
        if (input.latestForResourceIds?.length) predicates.push(sql`${sql.identifier('resource_id')} IN (${sql.join(input.latestForResourceIds.map(id => sql`${id}`), sql`, `)})`)
        if (input.resourceType) predicates.push(sql`${sql.identifier('resource_type')} = ${input.resourceType}`)
        if (input.resourceModel) predicates.push(sql`${sql.identifier('resource_model')} = ${input.resourceModel}`)
        if (input.resourceId) predicates.push(sql`${sql.identifier('resource_id')} = ${input.resourceId}`)
        if (input.locale) predicates.push(sql`${sql.identifier('locale')} = ${input.locale}`)
        if (input.shared !== undefined) predicates.push(input.shared ? sql`${sql.identifier('changes')} @> ${JSON.stringify([{ scope: { shared: true } }])}::jsonb` : sql`${sql.identifier('changes')} @> ${JSON.stringify([{ scope: { shared: false } }])}::jsonb`)
        if (input.action) predicates.push(sql`${sql.identifier('action')} = ${input.action}`)
        if (input.changedField) predicates.push(sql`${input.changedField} = ANY(${sql.identifier('changed_fields')})`)
        if (input.fieldIdentity?.length) {
          const segments = input.fieldIdentity.map((segment, index) => {
            const property = segment.startsWith('@') ? 'id' : 'name'
            const value = property === 'id' ? segment.slice(1) : segment
            return sql`change.value -> 'path' -> ${index}::int ->> ${property} = ${value}`
          })
          const scope = input.shared === undefined ? [] : [sql`change.value -> 'scope' -> 'shared' = ${JSON.stringify(input.shared)}::jsonb`]
          predicates.push(sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${sql.identifier('changes')}) AS change(value) WHERE ${sql.join([...segments, ...scope], sql` AND `)})`)
        }
        if (input.from) predicates.push(sql`${sql.identifier('created_at')} >= ${input.from}`)
        if (input.to) predicates.push(sql`${sql.identifier('created_at')} < ${input.to}`)
        const where = sql.join(predicates, sql` AND `)
        if (input.latestTranslationReviews) {
          const { ids, source } = input.latestTranslationReviews
          if (!ids.length) return { docs: [], totalDocs: 0 }
          // Older acknowledgements used the first changed field. A batch carries the path per entry.
          const latest = rowsOf(await executor.execute(sql`
            SELECT DISTINCT ON (resource_id, entry->>'targetId', COALESCE(entry->>'field', changed_fields[1]))
              log.id, operation_id, correlation_id, action, actor_type, actor_id, source, resource_type,
              resource_model, resource_id, locale, scope, version_before, version_after, created_at,
              ARRAY[COALESCE(entry->>'field', changed_fields[1])] AS changed_fields,
              jsonb_build_array(entry) AS changes, revision_references
            FROM public.operation_logs log CROSS JOIN LATERAL jsonb_array_elements(log.changes) AS items(entry)
            WHERE ${where} AND resource_id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
              AND entry->>'sourceLocale' = ${source}
            ORDER BY resource_id, entry->>'targetId', COALESCE(entry->>'field', changed_fields[1]), created_at DESC, id DESC
          `))
          return { docs: latest.map(operationRow), totalDocs: latest.length }
        }
        if (input.latestForResourceIds?.length) {
          const latest = rowsOf(await executor.execute(sql`
            SELECT DISTINCT ON (resource_id) * FROM ${sql.identifier('public', 'operation_logs')} WHERE ${where}
            ORDER BY resource_id, created_at DESC, id DESC
          `))
          return { docs: latest.map(operationRow), totalDocs: latest.length }
        }
        const { rows, pagination } = await databaseWindow(executor, {
          ...historyWindow(input), order: historyOrder, select: sql`*`,
          from: sql`FROM ${sql.identifier('public', 'operation_logs')} WHERE ${where}`,
        })
        return { docs: rows.map(operationRow), pagination, totalDocs: pagination && pagination.total ? pagination.total.items : rows.length }
      })
    },
    async getOperationRecord(input) {
      return safeOperation('read operation history', async () => {
        const predicates: SQL[] = [sql`${sql.identifier('id')} = ${input.id}`, sql`${sql.identifier('resource_type')} = ${input.resourceType}`, sql`${sql.identifier('resource_id')} = ${input.resourceId}`]
        if (input.resourceModel) predicates.push(sql`${sql.identifier('resource_model')} = ${input.resourceModel}`)
        const row = firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier('public', 'operation_logs')} WHERE ${sql.join(predicates, sql` AND `)} LIMIT 1`))
        return row ? operationRow(row) : null
      })
    },
  }
}

// A published value stays reserved for its document even after it changes in the draft.
async function assertIdentifiersAvailable(executor: Executor, model: PostgresModelSchema, id: string, data: DocumentData) {
  for (const field of model.model.fields) {
    if (field.type !== 'identifier' || !Object.hasOwn(data, field.name)) continue
    const value = data[field.name]
    if (typeof value !== 'string') continue
    const column = model.document.columns.find(candidate => candidate.fieldPath?.length === 1 && candidate.fieldPath[0] === field.name)
    if (!column) throw new OperationError('DATABASE_OPERATION_ERROR', `Missing storage for identifier "${model.model.id}.${field.name}".`)
    const key = JSON.stringify(['identifier', model.model.id, field.name, value])
    await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
    {
      const table = model.document
      const duplicate = firstRow(await executor.execute(sql`SELECT 1 FROM ${sql.identifier(table.name)}
        WHERE ${sql.identifier(column.name)} = ${value} AND id <> ${id}
        ${model.revisionTable ? sql`UNION ALL SELECT 1 FROM ${sql.identifier(model.revisionTable)}
          WHERE status = 'draft' AND document_id <> ${id} AND snapshot ->> ${field.name} = ${value}` : sql``} LIMIT 1`))
      if (duplicate) throw new OperationError('UNIQUE_CONFLICT', `Identifier "${field.name}" is already used by another document in "${model.model.id}".`,
        { validation: { path: `document.${field.name}`, reason: 'duplicateIdentifier' } })
    }
  }
}

async function insertDocument(domains: DocumentDomains, executor: Executor, models: ModelMap, model: PostgresModelSchema, table: PhysicalTable, scope: Scope, id: string, parentId: string | undefined, locale: string | undefined, data: DocumentData): Promise<Record<string, unknown>> {
  if (scope === 'document') await assertIdentifiersAvailable(executor, getModel(models, model.model.id), id, data)
  const flattened = flattenDocumentData(model.model.fields, data, scope)
  const columns = table.columns.filter(column => column.fieldPath && (model.model.publishing || flattened.values.has(pathKey(column.fieldPath))))
  const names = ['id', ...(parentId !== undefined ? ['parent_id'] : []), ...(locale !== undefined ? ['locale'] : []), ...columns.map(column => column.name)]
  const values: SQL[] = [sql`${id}`, ...(parentId !== undefined ? [sql`${parentId}`] : []), ...(locale !== undefined ? [sql`${locale}`] : [])]
  for (const column of columns) values.push(model.model.publishing ? sql`NULL` : databaseParameter(flattened.values.get(pathKey(column.fieldPath!))!, column, model, parentId ?? id, locale))
  const query = sql`INSERT INTO ${sql.identifier(table.name)} (${sql.join(names.map(name => sql.identifier(name)), sql`, `)}) VALUES (${sql.join(values, sql`, `)}) RETURNING *`
  const row = firstRow(await executor.execute(query))
  if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', `Insert into "${table.name}" returned no row.`)
  await writeRelations(domains, executor, models, model, model.relations, table, id, locale, flattened.relations)
  if (model.model.path && flattened.values.has('slug')) await domains.validatePaths(executor, models, model.model.id, locale, model.model.publishing ? 'published' : 'draft')
  return row
}

async function updateDocument(domains: DocumentDomains, executor: Executor, models: ModelMap, model: PostgresModelSchema, table: PhysicalTable, scope: Scope, id: string, locale: string | undefined, data: DocumentData, publishedAt?: string, currentRecord?: StoredDocument | StoredLocalizedDocument): Promise<Record<string, unknown>> {
  if (scope === 'document') await assertIdentifiersAvailable(executor, getModel(models, model.model.id), id, data)
  const flattened = flattenDocumentData(model.model.fields, data, scope)
  let columns = table.columns.filter(column => column.fieldPath && flattened.values.has(pathKey(column.fieldPath)))
  let document = id
  if (columns.some(c => c.encrypted)) {
    // A normal PATCH already read the locked logical record. Publication
    // compares against the stored publication instead of the incoming draft.
    const row = currentRecord ? undefined : firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(table.name)} WHERE id = ${id} FOR UPDATE`))
    if (row === null || row && locale && row.locale !== locale) throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing protected record.')
    document = currentRecord && 'parentId' in currentRecord ? currentRecord.parentId : String(row?.parent_id ?? id)
    const unchanged = new Set<string>()
    for (const column of columns) if (column.encrypted) {
      const raw = row?.[column.name]
      const path = pathKey(column.fieldPath!)
      const current = currentRecord ? column.fieldPath!.reduce<unknown>((value, part) => isRecord(value) ? value[part] : undefined, currentRecord.data)
        : raw == null ? null : openField(model, column, document, locale, raw).value
      if (equalContent(current, flattened.values.get(path))) unchanged.add(path)
    }
    columns = columns.filter(c => !unchanged.has(pathKey(c.fieldPath!)))
    if (row && !publishedAt && !columns.length && !flattened.relations.size) return row
  }
  const relationChanges = [...flattened.relations.keys()]
  if (!publishedAt && columns.length === 0 && relationChanges.length === 0) {
    const row = locale ? await selectLocalized(executor, table, id, locale) : await selectOne(executor, table, id)
    if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', `No document with id "${id}" exists in "${table.name}".`)
    return row
  }
  const values = columns.map(column => ({
    column: sql.identifier(column.name), value: databaseParameter(flattened.values.get(pathKey(column.fieldPath!))!, column, model, document, locale),
  }))
  const assignments = values.map(({ column, value }) => sql`${column} = ${value}`)
  if (publishedAt) assignments.push(sql`published_at = ${publishedAt}`)
  const changes = values.map(({ column, value }) => sql`${column} IS DISTINCT FROM ${value}`)
  for (const relation of model.relations) {
    const targets = relation.sourceTable === table.name ? flattened.relations.get(pathKey(relation.path)) : undefined
    if (targets) changes.push(sql`ARRAY(SELECT target_id FROM ${sql.identifier(relation.name)} WHERE source_id = ${id} ORDER BY position)
      IS DISTINCT FROM ${textArray(targets)}`)
  }
  assignments.push(sql`updated_at = CASE WHEN ${sql.join([sql`FALSE`, ...changes], sql` OR `)} THEN now() ELSE updated_at END`)
  let where = sql`${sql.identifier('id')} = ${id}`
  if (locale !== undefined) where = sql`${where} AND ${sql.identifier('locale')} = ${locale}`
  const query = sql`UPDATE ${sql.identifier(table.name)} SET ${sql.join(assignments, sql`, `)} WHERE ${where} RETURNING *`
  const row = firstRow(await executor.execute(query))
  if (!row) throw new OperationError('DATABASE_OPERATION_ERROR', `No document with id "${id}" exists in "${table.name}".`)
  await writeRelations(domains, executor, models, model, model.relations, table, id, locale, flattened.relations)
  if (model.model.path && flattened.values.has('slug')) await domains.validatePaths(executor, models, model.model.id, locale, model.model.publishing ? 'published' : 'draft')
  return row
}

async function writeRelations(domains: DocumentDomains, executor: Executor, models: ModelMap, model: PostgresModelSchema, relations: readonly PhysicalRelation[], sourceTable: PhysicalTable, sourceId: string, locale: string | undefined, values: ReadonlyMap<string, readonly string[]>): Promise<void> {
  for (const relation of relations) {
    if (relation.sourceTable !== sourceTable.name || !values.has(pathKey(relation.path))) continue
    const ids = values.get(pathKey(relation.path))!
    if (new Set(ids).size !== ids.length) throw new OperationError('DATABASE_OPERATION_ERROR', `Relationship "${relation.sourceModel}.${relation.field.path}" contains duplicate targets.`)
    if (relation.field.assignment === 'non-overlapping') {
      await domains.lockAssignments(executor, relation.targetModel)
    }
    const table = sql.identifier(relation.name)
    // Keep identical positions. Delete moved targets before inserting their new
    // positions so swaps satisfy both uniqueness constraints at every statement.
    const targets = JSON.stringify(ids)
    // The CTE and count see the same pre-delete snapshot. Count only survivors
    // to avoid issuing an empty INSERT (including statement-level triggers).
    const retained = firstRow(await executor.execute(sql`WITH removed AS (
        DELETE FROM ${table} WHERE source_id = ${sourceId}
          AND target_id IS DISTINCT FROM (${targets}::jsonb ->> position)
      ) SELECT count(*)::int AS kept FROM ${table} WHERE source_id = ${sourceId}
        AND target_id = (${targets}::jsonb ->> position)`))
    if (ids.length && Number(retained?.kept) !== ids.length) {
      await executor.execute(sql`INSERT INTO ${table} (source_id, target_id, position)
        SELECT ${sourceId}, target.id, target.ordinal - 1
        FROM jsonb_array_elements_text(${targets}::jsonb) WITH ORDINALITY AS target(id, ordinal)
        WHERE NOT EXISTS (SELECT 1 FROM ${table} retained
          WHERE retained.source_id = ${sourceId} AND retained.position = target.ordinal - 1)`)
    }
    if (relation.field.assignment === 'non-overlapping') {
      const stage = model.model.publishing ? 'published' : 'draft'
      await domains.validateAssignments(executor, models, relation.targetModel, locale, stage)
    }
  }
}

function activeContent(model: string, id: SQL): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM public.content_trash AS trashed WHERE trashed.model = ${model} AND trashed.document_id = ${id})`
}

export async function readEditorialFeed(executor: Executor, models: readonly PostgresModelSchema[], locales: readonly string[], defaultLocale: string | undefined, input: EditorialFeedQuery): Promise<readonly EditorialFeedEntry[]> {
  if (!editorialFeedModes.includes(input.mode) || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > editorialFeedMaxLimit ||
      input.locale !== undefined && !locales.includes(input.locale)) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid editorial feed scope or limit.')
  }
  const published = input.mode === 'published'
  const drafts = input.mode === 'drafts'
  const edited = input.mode === 'edited'
  const perspective = published ? 'published' : 'draft'
  const grants = new Map<string, EditorialFeedQuery['grants'][number] | null>()
  for (const grant of input.grants) {
    if (grant.perspective === perspective) grants.set(grant.model, grants.has(grant.model) ? null : grant)
  }
  const branches: SQL[] = []
  for (const model of models) {
    const grant = grants.get(model.model.id)
    if (!grant || model.model.upload ||
        grant.ids !== 'all' && (!Array.isArray(grant.ids) || !grant.ids.length || !grant.ids.every(isDocumentId))) continue
    const { document, localized } = model
    if ((published || drafts) && !model.model.publishing) continue
    if (drafts && grant.comparePublication !== true) continue
    if (localized ? grant.locales !== 'all' &&
        (!Array.isArray(grant.locales) || !grant.locales.every(locale => locales.includes(locale)))
      : grant.locales !== 'unlocalized') continue
    // The all-locales feed needs a deterministic, authorized title scope for a shared edit.
    if (edited && localized && input.locale === undefined && !defaultLocale) continue
    const allowedLocales = locales.filter(locale => (input.locale === undefined || input.locale === locale) &&
      (grant.locales === 'all' || Array.isArray(grant.locales) && grant.locales.includes(locale)))
    if (localized && !allowedLocales.length) continue
    const source = document
    const variant = localized
    const workingWithPublication = !published && grant.comparePublication === true && model.model.publishing
    const stage = published ? 'published' : 'draft'
    const publishedAlias = localized ? 'pl' : 'pp'
    const sharedChanged = workingWithPublication ? differencesBetweenStages(model, document, 'p', 'pp') : sql`FALSE`
    const localeChanged = workingWithPublication && localized ? differencesBetweenStages(model, localized, 'l', 'pl') : sql`FALSE`
    const status = published ? sql`'published'::text` : workingWithPublication
      ? sql`CASE WHEN ${sql.identifier(publishedAlias)}.id IS NULL THEN 'draft'
          WHEN ${sharedChanged} OR ${localeChanged} THEN 'modified' ELSE 'published' END` : sql`NULL::text`
    const workingTime = variant ? sql`GREATEST(p.updated_at, l.updated_at)` : sql`p.updated_at`
    const timestamp = published
      ? variant ? sql`GREATEST(p.published_at, l.published_at)` : sql`p.published_at`
      : drafts && variant
        ? sql`CASE WHEN pl.id IS NULL THEN ${workingTime}
            ELSE GREATEST(CASE WHEN ${sharedChanged} THEN p.updated_at END, CASE WHEN ${localeChanged} THEN l.updated_at END) END`
        : edited ? sql`activity.created_at`
          : workingTime
    const titleColumn = (variant?.columns.find(column => column.dataType === 'text' && column.fieldPath?.length === 1 && column.fieldPath[0] === grant.titleField)
      ?? source.columns.find(column => column.dataType === 'text' && column.fieldPath?.length === 1 && column.fieldPath[0] === grant.titleField))
    const titleSource = variant?.columns.some(column => column === titleColumn) ? 'l' : 'p'
    const titleValue = titleColumn && !model.model.singleton
      ? titleSource === 'l' && edited && variant && input.locale === undefined && defaultLocale
        ? sql`CASE WHEN activity.has_localized_change THEN l.${sql.identifier(titleColumn.name)} ELSE default_title.${sql.identifier(titleColumn.name)} END`
        : sql`${sql.identifier(titleSource)}.${sql.identifier(titleColumn.name)}`
      : sql`NULL::text`
    const title = titleColumn && !model.model.singleton ? sql`left(${titleValue}, 512)` : sql`NULL::text`
    const rowLocale = edited && variant
      ? input.locale !== undefined ? sql`l.locale` : sql`CASE WHEN activity.has_localized_change THEN activity.locale ELSE NULL::text END`
      : variant ? sql`l.locale` : sql`NULL::text`
    const rows = sql`SELECT ${model.model.id}::text AS model, p.id, ${rowLocale} AS locale,
        ${title} AS title, ${status} AS status, ${timestamp} AS occurred_at,
        ${variant ? sql`l.locale` : sql`NULL::text`} AS variant_locale,
        ${edited ? sql`activity.id::text` : sql`NULL::text`} AS activity_id,
        ${edited ? sql`activity.locale` : sql`NULL::text`} AS activity_locale,
        ${edited ? sql`activity.has_localized_change` : sql`FALSE`} AS activity_has_localized_change
      FROM ${documentSource(model, input.locale, stage)} p
      ${variant ? sql`JOIN ${localizedSource(model, stage)} l ON l.parent_id = p.id AND l.locale = ANY(${textArray(allowedLocales)})` : sql``}
      ${edited && variant && input.locale === undefined && defaultLocale
        ? sql`LEFT JOIN ${localizedSource(model, stage)} default_title ON default_title.parent_id = p.id AND default_title.locale = ${defaultLocale}` : sql``}
      ${workingWithPublication ? sql`LEFT JOIN ${documentSource(model, undefined, 'published')} pp ON pp.id = p.id` : sql``}
      ${workingWithPublication && variant
        ? sql`LEFT JOIN ${localizedSource(model, 'published')} pl ON pl.parent_id = pp.id AND pl.locale = l.locale` : sql``}
      ${edited ? sql`JOIN LATERAL (
          SELECT log.id, log.locale, log.created_at,
            EXISTS (SELECT 1 FROM jsonb_array_elements(log.changes) AS change(value)
              WHERE change.value -> 'scope' ->> 'shared' = 'false') AS has_localized_change
          FROM public.operation_logs AS log
          WHERE log.resource_type = 'document' AND log.resource_model = ${model.model.id} AND log.resource_id = p.id
            AND cardinality(log.changed_fields) > 0
            AND log.action NOT IN ('content.publish', 'content.unpublish', 'content.delete', 'content.deleteLocale', 'content.trash', 'content.restoreTrash')
            ${variant ? sql`AND (log.locale IS NULL OR log.locale = l.locale OR (
              EXISTS (SELECT 1 FROM jsonb_array_elements(log.changes) AS change(value)
                WHERE change.value -> 'scope' ->> 'shared' = 'true')
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(log.changes) AS change(value)
                WHERE change.value -> 'scope' ->> 'shared' = 'false')
            ))` : sql`AND log.locale IS NULL`}
          ORDER BY log.created_at DESC, log.id DESC LIMIT 1
        ) activity ON TRUE` : sql``}
      WHERE ${activeContent(model.model.id, sql`p.id`)}
      ${grant.ids === 'all' ? sql`` : sql`AND p.id = ANY(${textArray(grant.ids)})`}`
    // Reduce locale variants before taking the bounded candidates for each model.
    // A model's rows beyond its own top N cannot enter the global top N.
    const eligible = sql`SELECT * FROM (${rows}) eligible WHERE occurred_at IS NOT NULL
      ${drafts ? sql`AND status IN ('draft', 'modified')` : sql``}`
    const unique = variant && input.locale === undefined
      ? sql`SELECT DISTINCT ON (id) * FROM (${eligible}) variants
          ORDER BY id, occurred_at DESC, activity_id DESC,
            ${edited && defaultLocale ? sql`CASE WHEN activity_has_localized_change THEN variant_locale = activity_locale
              ELSE variant_locale = ${defaultLocale} END DESC,` : sql``} locale`
      : eligible
    branches.push(sql`(SELECT * FROM (${unique}) candidates ORDER BY occurred_at DESC, id LIMIT ${input.limit})`)
  }
  if (!branches.length) return []
  const rows = rowsOf(await executor.execute(sql`SELECT * FROM (${sql.join(branches, sql` UNION ALL `)}) feed
    ORDER BY occurred_at DESC, model, id LIMIT ${input.limit}`))
  input.signal?.throwIfAborted()
  return rows.map(row => ({
    model: String(row.model), id: String(row.id), occurredAt: timestampValue(row.occurred_at),
    ...(typeof row.locale === 'string' ? { locale: row.locale } : {}),
    ...(typeof row.title === 'string' && row.title.trim() ? { title: row.title.trim() } : {}),
    ...(row.status === 'draft' || row.status === 'modified' || row.status === 'published' ? { status: row.status } : {}),
  }))
}

async function selectOne(executor: Executor, table: PhysicalTable, id: string): Promise<Record<string, unknown> | null> {
  return firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('id')} = ${id} LIMIT 1`))
}

async function selectLocalized(executor: Executor, table: PhysicalTable, id: string, locale: string): Promise<Record<string, unknown> | null> {
  return firstRow(await executor.execute(sql`SELECT * FROM ${sql.identifier(table.name)} WHERE ${sql.identifier('id')} = ${id} AND ${sql.identifier('locale')} = ${locale} LIMIT 1`))
}

async function readDocumentWithLocale(executor: Executor, model: PostgresModelSchema, id: string, locale: string, stage: 'draft' | 'published' | undefined): Promise<StoredDocumentResult | null> {
  const localized = model.localized
  if (!localized) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${model.model.id}" has localization disabled.`)
  const query = sql`SELECT ${rowJson(model.document, 'p')} AS parent_row, ${rowJson(localized, 'l')} AS locale_row FROM ${documentSource(model, locale, stage)} AS p INNER JOIN ${localizedSource(model, stage)} AS l ON l.${sql.identifier('parent_id')} = p.${sql.identifier('id')} WHERE p.${sql.identifier('id')} = ${id} AND l.${sql.identifier('locale')} = ${locale} AND ${activeContent(model.model.id, sql`p.id`)} LIMIT 1`
  const row = firstRow(await executor.execute(query))
  if (!row) return null
  return storedResult(executor, model.model.id, model, asRow(row.parent_row), asRow(row.locale_row))
}

async function findDocuments(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, locales: readonly string[], input: Parameters<DatabaseOperations['findDocuments']>[0]): ReturnType<DatabaseOperations['findDocuments']> {
  const source = getModel(models, input.model)
  const model = source
  const localized = model.localized !== undefined
  const locale = input.locale
  if (localized) {
    if (!locale) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" requires a locale.`)
    if (!locales.includes(locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not selected for model "${input.model}".`, { errorReason: 'localeNotSupported' })
  } else if (locale !== undefined) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${input.model}" does not use localization.`)

  const includeMissing = localized && (input.allLocales || input.translation === 'missing' || input.translation === 'unpublished' || includesMissingLocale(input.where))
  const join = includeMissing ? sql`LEFT JOIN` : sql`INNER JOIN`
  const from = filterSource(model, input, includeMissing)
  const predicates: SQL[] = input.includeTrash ? [] : [activeContent(input.model, sql`p.id`)]
  const statuses = (field: '$translation' | '$publication', value: unknown) => statusPredicate(source, input, field, value)
  if (input.tags) predicates.push(tagPredicate(input.tags, input.model, sql`p.id`))
  if (input.where) predicates.push(predicateSql(input.where, model, statuses, models, input))
  if (input.translation) predicates.push(statuses('$translation', input.translation))
  if (input.stage === 'published' && localized && includeMissing && source.localized) {
    predicates.push(sql`EXISTS (SELECT 1 FROM ${localizedSource(source, 'published')} AS published WHERE published.parent_id = p.id AND published.locale IN (${sql.join(locales.map(code => sql`${code}`), sql`, `)}))`)
  }
  if (input.publication) predicates.push(statuses('$publication', input.publication))
  const whereClause = predicates.length ? sql` WHERE ${sql.join(predicates, sql` AND `)}` : sql``
  if (input.measure) return readMeasure(input.measure)

  async function readMeasure(request: NonNullable<typeof input.measure>): ReturnType<DatabaseOperations['findDocuments']> {
    const dimensionColumn = request.dimension && !request.dimension.reference
      ? queryColumn(model, [request.dimension.name], request.dimension.localized) : undefined
    const dimension = dimensionColumn && request.dimension?.exact ? sql`${dimensionColumn}::text` : dimensionColumn
    const referenceKey = request.dimension?.reference && !request.dimension.reference.many
      ? queryColumn(model, [request.dimension.name], request.dimension.localized) : undefined
    const dimensionKey = referenceKey ?? dimension
    const field = request.field ? queryColumn(model, [request.field.name], request.field.localized) : undefined
    if (request.aggregate !== 'count' && !field)
      throw new OperationError('QUERY_VALIDATION_ERROR', `Aggregate "${request.aggregate}" requires a field.`)
    const value = field ?? sql`NULL`
    const measureValue = sql`measure_value`
    const dimensionRequest = request.dimension
    const operation = request.aggregate === 'count' ? sql`count(*)::text`
      : request.aggregate === 'countDistinct' ? sql`count(DISTINCT ${measureValue})::text`
        : request.aggregate === 'sum' ? sql`sum(${measureValue})::text`
          : request.aggregate === 'avg' ? sql`avg(${measureValue})::text`
            : request.aggregate === 'min' ? sql`min(${measureValue})::text`
              : sql`max(${measureValue})::text`
    let prefix: SQL
    let query: SQL
    const matchingFields = sql`p.id AS logical_id, ${request.dimension?.localized ? sql`l.id` : sql`p.id`} AS relation_source_id,
        ${dimensionKey ?? sql`NULL`} AS dimension_value, ${value} AS measure_value`
    if (input.search) {
        const matches = await postgresAdministrativeMatches(executor, models, {
          model: input.model, stage: input.stage ?? 'draft', query: input.search.query, fields: input.search.fields,
          ...(locale ? { locale } : {}), ...(input.allLocales ? { allLocales: true, locales } : {}),
          candidates: sql`eligible_documents`, matchIdentity: true,
        })
        prefix = sql`WITH eligible_documents AS NOT MATERIALIZED (SELECT p.id AS logical_id ${from}${whereClause}),
          matched AS MATERIALIZED (${matches}), matching AS (
            SELECT ${matchingFields} ${from} JOIN matched ON matched.document_id COLLATE "default" = p.id WHERE true
          )`
    } else {
        prefix = sql`WITH matching AS (
          SELECT ${matchingFields} ${from}${whereClause}
        )`
    }
    if (request.dimension?.reference) {
      const reference = request.dimension.reference
      const visibility = reference.visibility
      if (!visibility) throw new OperationError('QUERY_VALIDATION_ERROR', 'Reference dimensions require an authorized target scope.')
      const target = getModel(models, reference.target)
      const targetAccess = visibility.access === false ? sql`FALSE` : visibility.access
          ? predicateSql(visibility.access, target, () => {
            throw new OperationError('QUERY_VALIDATION_ERROR', 'Unsupported reference status predicate.')
          }, models, visibility)
          : sql`TRUE`
      const targetScope = sql`target_scope AS (
          SELECT p.id AS target_id ${filterSource(target, visibility)}
          WHERE ${activeContent(target.model.id, sql`p.id`)} AND (${targetAccess})
      )`
      let pairs: SQL
      if (reference.many) {
          const fieldName = request.dimension.name
          const relation = model.relations.find(item => item.field.path === fieldName)
          if (!relation) throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing relationship mapping.')
          pairs = sql`reference_pairs AS (
            SELECT DISTINCT matching.logical_id, edges.target_id
            FROM matching
            JOIN ${relationSource(model, relation, input.stage, locale)} AS edges
              ON edges.source_id = matching.relation_source_id
          )`
      } else {
          pairs = sql`reference_pairs AS (
            SELECT DISTINCT logical_id, dimension_value AS target_id
            FROM matching WHERE dimension_value IS NOT NULL
          )`
      }
      query = sql`${prefix}, ${targetScope}, ${pairs}
          SELECT reference_pairs.target_id AS dimension_value, ${operation} AS value, count(*)::text AS total_docs
          FROM reference_pairs
          JOIN target_scope ON target_scope.target_id = reference_pairs.target_id
          JOIN matching ON matching.logical_id = reference_pairs.logical_id
          GROUP BY reference_pairs.target_id
          ORDER BY reference_pairs.target_id COLLATE "C" ASC
          LIMIT 101`
    } else {
      query = dimension
          ? sql`${prefix}
              SELECT dimension_value, ${operation} AS value, count(*)::text AS total_docs
              FROM matching GROUP BY dimension_value ORDER BY dimension_value ASC NULLS FIRST LIMIT 101`
          : sql`${prefix}
              SELECT ${operation} AS value, count(*)::text AS total_docs FROM matching`
    }
    const previous = firstRow(await executor.execute(sql`SELECT current_setting('statement_timeout') AS value`))?.value
    if (typeof previous !== 'string') throw new OperationError('DATABASE_OPERATION_ERROR', 'Statement timeout is unavailable.')
    await executor.execute(sql`SELECT set_config('statement_timeout', CASE
      WHEN ${previous} = '0' THEN '2s' ELSE LEAST(2000, CEIL(EXTRACT(EPOCH FROM ${previous}::interval) * 1000)::integer)::text || 'ms'
    END, true)`)
    const rows = rowsOf(await executor.execute(query))
    await executor.execute(sql`SELECT set_config('statement_timeout', ${previous}, true)`)
    if (request.dimension && rows.length > 100)
      throw new OperationError('QUERY_VALIDATION_ERROR', 'Aggregate dimensions are limited to 100 groups.')
    const parseValue = (raw: unknown): number | string | null => {
      if (raw === null || raw === undefined) return null
      const string = String(raw)
      if (request.field?.exact && request.aggregate !== 'count' && request.aggregate !== 'countDistinct') return string
      const number = Number(string)
      if (!Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER ||
          ((request.aggregate === 'count' || request.aggregate === 'countDistinct') && !Number.isSafeInteger(number)))
        throw new OperationError('QUERY_VALIDATION_ERROR', 'Aggregate result exceeds the safe numeric range.')
      return number
    }
    const totalDocs = rows.reduce((sum, row) => sum + Number(row.total_docs), 0)
    if (!Number.isSafeInteger(totalDocs))
      throw new OperationError('QUERY_VALIDATION_ERROR', 'Aggregate root count exceeds the safe numeric range.')
    const measure = dimensionRequest
      ? rows.map(row => ({
        key: dimensionRequest.reference ? String(row.dimension_value)
          : row.dimension_value === undefined ? null : row.dimension_value as string | number | boolean | null,
        value: parseValue(row.value),
      }))
      : parseValue(rows[0]?.value)
    return { records: [], totalDocs, measure }
  }
  const readWindow = async (prefix: SQL, matching: SQL, count: SQL) => {
    const { rows, pagination } = await databaseWindow(executor, {
      ...input.window!, prefix, count, from: matching,
      select: sql`${rowJson(model.document, 'p')} AS parent_row, ${localized ? rowJson(model.localized!, 'l') : sql`NULL`} AS locale_row`,
      order: input.search?.relevance ? [{ expression: sql`matched.score`, direction: 'desc' }, { expression: sql`p.id`, direction: 'asc', nullable: false }]
        : input.sort.map(sort => ({ ...sort, nullable: sort.path.length !== 1 || sort.path[0] !== 'id', expression: sortColumn(model, sort) })),
    })
    const parents = rows.map(row => asRow(row.parent_row))
    const translations = rows.flatMap(row => row.locale_row == null ? [] : [asRow(row.locale_row)])
    const relations = await loadRelationValues(executor, model, parents, translations)
    const records = await Promise.all(rows.map(row => storedResult(executor, input.model, model, asRow(row.parent_row),
      row.locale_row == null ? undefined : asRow(row.locale_row), relations)))
    return { records, pagination, totalDocs: pagination && pagination.total ? pagination.total.items : records.length }
  }
  if (input.search) {
    const matches = await postgresAdministrativeMatches(executor, models, {
      model: input.model, stage: input.stage ?? 'draft', query: input.search.query, fields: input.search.fields,
      ...(locale ? { locale } : {}), ...(input.allLocales ? { allLocales: true, locales } : {}),
      candidates: sql`eligible_documents`, matchIdentity: true,
    })
    if (input.window) return readWindow(
      sql`WITH eligible_documents AS NOT MATERIALIZED (SELECT p.id AS logical_id ${from}${whereClause}), matched AS MATERIALIZED (${matches})`,
      sql`${from} JOIN matched ON matched.document_id COLLATE "default" = p.id WHERE true`, sql`SELECT count(*) AS total_docs FROM matched`)
    const order = input.search.relevance ? [sql`matched.score DESC`, sql`p.id ASC`] : input.sort.map(sort =>
      sql`${sortColumn(model, sort)} ${sql.raw(sort.direction === 'desc' ? 'DESC' : 'ASC')}`)
    const selected = input.limit ? sql`SELECT ${rowJson(model.document, 'p')} AS parent_row,
      ${localized ? rowJson(model.localized!, 'l') : sql`NULL`} AS locale_row,
      row_number() OVER (ORDER BY ${sql.join(order, sql`, `)}) AS position
      ${from} JOIN matched ON matched.document_id COLLATE "default" = p.id
      ORDER BY ${sql.join(order, sql`, `)} LIMIT ${input.limit} OFFSET ${input.offset}` :
      sql`SELECT NULL AS parent_row, NULL AS locale_row, 0 AS position WHERE false`
    const rows = rowsOf(await executor.execute(sql`
      WITH eligible_documents AS NOT MATERIALIZED (SELECT p.id AS logical_id ${from}${whereClause}),
      matched AS MATERIALIZED (${matches}), page AS (${selected})
      SELECT page.*, totals.total_docs FROM (SELECT count(*)::int AS total_docs FROM matched) totals
      LEFT JOIN page ON true ORDER BY page.position`))
    const pageRows = rows.filter(row => row.parent_row != null)
    const parents = pageRows.map(row => asRow(row.parent_row))
    const translations = pageRows.flatMap(row => row.locale_row == null ? [] : [asRow(row.locale_row)])
    const relations = await loadRelationValues(executor, model, parents, translations)
    const records = await Promise.all(pageRows.map(row => storedResult(executor, input.model, model, asRow(row.parent_row),
      row.locale_row == null ? undefined : asRow(row.locale_row), relations)))
    return { records, totalDocs: Number(rows[0]?.total_docs ?? 0) }
  }
  // Every locale has exactly one parent (FK) and at most one row per
  // parent/locale. Draft membership needs neither the parent nor its snapshot.
  // Never drop a join that carries a caller or record access predicate.
  const unfiltered = !input.tags && !input.where && !input.translation && !input.publication
  const working = model.model.publishing && input.stage !== 'published'
  const metadata = (path: readonly string[]) => path.length === 1 && ['id', 'createdAt', 'updatedAt'].includes(path[0]!)
  function needsShared(predicate: DatabasePredicate): boolean {
    if (predicate.kind === 'reference') return true
    if ('predicates' in predicate) return predicate.predicates.some(needsShared)
    return !predicate.localized && !metadata(predicate.path)
  }
  function singleId(predicate: DatabasePredicate): boolean {
    if ('predicates' in predicate) return predicate.kind === 'and' && predicate.predicates.some(singleId)
    return predicate.path.length === 1 && predicate.path[0] === 'id' && predicate.operator === 'eq'
  }
  const localFilter = working && !input.translation && !input.publication &&
    (!input.where || !needsShared(input.where))
  const localOrder = localFilter && input.sort.every(sort => sort.localized || metadata(sort.path))
  const narrowSource = (overlay: boolean) => localized
    ? sql` FROM ${sql.identifier(model.document.name)} p ${join} ${overlay ? localizedSource(model, input.stage) : sql.identifier(model.localized!.name)} l ON l.parent_id = p.id AND l.locale = ${locale}`
    : sql` FROM ${sql.identifier(model.document.name)} p`
  const narrow = localFilter ? narrowSource(Boolean(input.where)) : from
  const countQuery = localized && unfiltered && (working || !model.model.publishing)
    ? includeMissing
      ? sql`SELECT count(*)::int AS total_docs FROM ${sql.identifier(model.document.name)} p${whereClause}`
      : sql`SELECT count(*)::int AS total_docs FROM ${sql.identifier(model.localized!.name)} l WHERE l.locale = ${locale} AND ${activeContent(input.model, sql`l.parent_id`)}`
    : sql`SELECT count(*)::int AS total_docs${narrow}${whereClause}`
  if (input.window) return readWindow(sql``, sql`${from}${whereClause}`, countQuery)
  const count = async () => Number(firstRow(await executor.execute(countQuery))?.total_docs ?? 0)
  if (input.limit === 0) return { records: [], totalDocs: await count() }
  // An incomplete first page already contains every match. Keep exact counts
  // for full pages and for offsets beyond the last result.
  const unique = model.model.singleton || (input.where && singleId(input.where))
  const deferred = input.offset === 0 && (unique || input.where)
  const total = deferred ? undefined : await count()
  const orderBy = input.sort.map(sort => {
    const column = sortColumn(model, sort)
    return sql`${column} ${sql.raw(sort.direction === 'desc' ? 'DESC' : 'ASC')}`
  })
  const orderClause = orderBy.length ? sql` ORDER BY ${sql.join(orderBy, sql`, `)}` : sql``
  const page = sql`${from}${whereClause}${orderClause} LIMIT ${input.limit} OFFSET ${input.offset}`
  // PostgreSQL evaluates target expressions on skipped rows below Limit. Bound the
  // page first and restate its ordering outside the subquery for deterministic ties.
  const candidates = localOrder && !input.where && input.sort.some(sort => sort.localized)
    ? narrowSource(true) : narrow
  // Count over narrow keys before LIMIT. For localized predicates this avoids
  // a second draft scan and lets the planner join translations in bulk.
  const windowTotal = deferred && !unique && localOrder && localized
  const sourcePage = localOrder
    ? sql`${from} JOIN (SELECT p.id${windowTotal ? sql`, count(*) OVER () AS matched` : sql``}${candidates}${whereClause}${orderClause} LIMIT ${input.limit} OFFSET ${input.offset}) selected ON selected.id = p.id${orderClause}`
    : !localized && input.offset > 0
    ? sql` FROM (SELECT p.*${page}) AS p${orderClause}`
    : page
  const query = localized
    ? sql`SELECT ${rowJson(model.document, 'p')} AS parent_row, ${rowJson(model.localized!, 'l')} AS locale_row${windowTotal ? sql`, selected.matched AS page_total` : sql``}${sourcePage}`
    : sql`SELECT ${rowJson(model.document, 'p')} AS parent_row${sourcePage}`
  const rows = rowsOf(await executor.execute(query))
  const totalDocs = windowTotal ? Number(rows[0]?.page_total ?? 0) : total ?? (unique || rows.length < input.limit ? rows.length : await count())
  const parentRows = rows.map(row => asRow(row.parent_row))
  const localeRows = localized ? rows.flatMap(row => row.locale_row == null ? [] : [asRow(row.locale_row)]) : []
  const relationValues = await loadRelationValues(executor, model, parentRows, localeRows)
  const records = await Promise.all(rows.map(row => storedResult(executor, input.model, model, asRow(row.parent_row),
    localized && row.locale_row != null ? asRow(row.locale_row) : undefined, relationValues)))
  return { records, totalDocs }
}

type RelationValues = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>

interface LifecycleStageSnapshot {
  readonly trashed?: boolean
  readonly id: string
  readonly document?: StoredDocument
  readonly locales: ReadonlyMap<string, StoredLocalizedDocument>
}

async function readLifecycleStage(executor: Executor, source: PostgresModelSchema, ids: readonly string[], stage: 'draft' | 'published', mode: 'active' | 'trash' | 'all' = 'active', locale?: string): Promise<readonly LifecycleStageSnapshot[]> {
  const model = source
  const idList = sql.join(ids.map(id => sql`${id}`), sql`, `)
  const active = activeContent(source.model.id, sql`p.id`)
  const trashFlag = mode === 'all' ? sql`, NOT ${active} AS integrity_trashed` : sql``
  const state = mode === 'all' ? sql`TRUE` : mode === 'trash' ? sql`NOT ${active}` : active
  const parentRows = rowsOf(await executor.execute(sql`SELECT p.* ${trashFlag} FROM ${documentSource(model, locale, stage)} p WHERE p.id IN (${idList}) AND ${state}`))
  if (parentRows.length === 0) return []
  const parentIds = parentRows.map(row => String(row.id))
  const localeRows = model.localized
    ? rowsOf(await executor.execute(sql`SELECT * FROM ${localizedSource(model, stage)} l WHERE ${sql.identifier('parent_id')} IN (${sql.join(parentIds.map(id => sql`${id}`), sql`, `)})`))
    : []
  const relationValues = await loadRelationValues(executor, model, parentRows, localeRows)
  const byParent = new Map<string, Map<string, StoredLocalizedDocument>>()
  for (const row of localeRows) {
    const stored = await storedLocalized(executor, model.model.id, model, model.localized!, row, relationValues)
    const locales = byParent.get(stored.parentId) ?? new Map<string, StoredLocalizedDocument>()
    locales.set(stored.locale, stored)
    byParent.set(stored.parentId, locales)
  }
  return Promise.all(parentRows.map(async row => {
    const document = await storedDocument(executor, model.model.id, model, model.document, row, relationValues)
    return { id: document.id, document, ...(row.integrity_trashed === true ? { trashed: true } : {}), locales: byParent.get(document.id) ?? new Map<string, StoredLocalizedDocument>() }
  }))
}

async function loadRelationValues(executor: Executor, model: PostgresModelSchema, parentRows: readonly Record<string, unknown>[], localeRows: readonly Record<string, unknown>[]): Promise<RelationValues> {
  const values = new Map<string, ReadonlyMap<string, readonly string[]>>()
  for (const relation of model.relations) {
    const sourceRows = relation.sourceTable === model.document.name ? parentRows : relation.sourceTable === model.localized?.name ? localeRows : []
    const sourceIds = [...new Set(sourceRows.filter(row => !isRecord(row.__draft_links) || !Object.hasOwn(row.__draft_links, relation.field.path)).map(row => String(row.id))) ]
    if (sourceIds.length === 0) continue
    const sourceIdList = sql.join(sourceIds.map(id => sql`${id}`), sql`, `)
    const result = await executor.execute(sql`SELECT ${sql.identifier('source_id')}, ${sql.identifier('target_id')} FROM ${sql.identifier(relation.name)} WHERE ${sql.identifier('source_id')} IN (${sourceIdList}) ORDER BY ${sql.identifier('source_id')}, ${sql.identifier('position')}`)
    const bySource = new Map<string, string[]>()
    for (const row of rowsOf(result)) {
      const sourceId = String(row.source_id)
      const targetIds = bySource.get(sourceId) ?? []
      targetIds.push(String(row.target_id))
      bySource.set(sourceId, targetIds)
    }
    values.set(relation.name, bySource)
  }
  return values
}

function singletonSelect(model: PostgresModelSchema, localized: boolean, locale?: string, stage?: 'draft' | 'published'): SQL {
  if (localized) {
    return sql`SELECT ${rowJson(model.document, 'p')} AS parent_row, ${rowJson(model.localized!, 'l')} AS locale_row FROM ${documentSource(model, locale, stage)} AS p LEFT JOIN ${localizedSource(model, stage)} AS l ON l.${sql.identifier('parent_id')} = p.${sql.identifier('id')} AND l.${sql.identifier('locale')} = ${locale!} WHERE p.${sql.identifier('singleton_key')} = 1 AND ${activeContent(model.model.id, sql`p.id`)} LIMIT 1`
  }
  return sql`SELECT ${rowJson(model.document, 'p')} AS parent_row FROM ${documentSource(model, undefined, stage)} AS p WHERE p.${sql.identifier('singleton_key')} = 1 AND ${activeContent(model.model.id, sql`p.id`)} LIMIT 1`
}

function rowJson(table: PhysicalTable, alias: string): SQL {
  const exact = table.columns.filter(column => column.dataType === 'numeric')
  const row = sql`to_jsonb(${sql.identifier(alias)})`
  if (!exact.length) return row
  const names = sql`ARRAY[${sql.join(exact.map(column => sql`${column.name}`), sql`, `)}]::text[]`
  const entries = sql.join(exact.flatMap(column => [sql`${column.name}::text`, sql`${sql.identifier(alias)}.${sql.identifier(column.name)}::text`]), sql`, `)
  return sql`(${row} - ${names}) || jsonb_build_object(${entries})`
}

function differencesBetweenStages(model: PostgresModelSchema, table: PhysicalTable, draftAlias: string, publishedAlias: string): SQL {
  const draft = sql.identifier(draftAlias), published = sql.identifier(publishedAlias)
  const columns = table.columns.flatMap(column => column.encrypted
    ? [sql`substring(${draft}.${sql.identifier(column.name)} from 1 for 32) IS DISTINCT FROM substring(${published}.${sql.identifier(column.name)} from 1 for 32)`]
    : column.fieldPath ? [sql`${draft}.${sql.identifier(column.name)} IS DISTINCT FROM ${published}.${sql.identifier(column.name)}`] : [])
  const relations = model.relations.flatMap(relation => relation.sourceTable === table.name ? [
    sql`((${draft}.__draft_links -> ${relation.field.path}::text) IS NOT NULL AND (${draft}.__draft_links -> ${relation.field.path}::text)
      IS DISTINCT FROM to_jsonb(ARRAY(SELECT target_id FROM ${sql.identifier(relation.name)} WHERE source_id = ${published}.id ORDER BY position)))`,
  ] : [])
  return sql`(${sql.join([sql`FALSE`, ...columns, ...relations], sql` OR `)})`
}

function statusPredicate(source: PostgresModelSchema, input: Parameters<DatabaseOperations['findDocuments']>[0],
  field: '$publication' | '$translation', value: unknown): SQL {
  const localized = source.localized !== undefined
  const locale = input.locale
  if (field === '$translation') {
    const matches = typeof value === 'string' ? input.coverageMatches?.get(value) : undefined
    if (matches) return matches.length ? sql`p.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(matches)}::jsonb))` : sql`FALSE`
    if (value === 'missing') return sql`l.id IS NULL`
    if (value === 'exists') return sql`l.id IS NOT NULL`
    const table = source.localized
    if (!table || value !== 'published' && value !== 'unpublished') throw new OperationError('INVALID_LOCALIZATION', 'This model does not publish localized content.')
    const exists = sql`EXISTS (SELECT 1 FROM ${sql.identifier(table.name)} AS published WHERE published.published_at IS NOT NULL AND published.parent_id = p.id AND published.locale = ${locale})`
    return value === 'published' ? exists : sql`NOT ${exists}`
  }
  const published = localized ? source.localized : source.document
  if (!published || !source.model.publishing || input.stage === 'published') throw new OperationError('INVALID_OPERATION', 'Publication filters require the working perspective.')
  const match = localized ? sql`published.parent_id = p.id AND published.locale = ${locale}` : sql`published.id = p.id`
  if (value === 'draft') {
    const exists = sql`EXISTS (SELECT 1 FROM ${sql.identifier(published.name)} AS published WHERE published.published_at IS NOT NULL AND ${match})`
    return localized ? sql`l.id IS NOT NULL AND NOT ${exists}` : sql`NOT ${exists}`
  }
  const sharedChanged = differencesBetweenStages(source, source.document, 'p', localized ? 'published_parent' : 'published')
  const localizedChanged = source.localized ? differencesBetweenStages(source, source.localized, 'l', 'published') : sql`FALSE`
  const sharedJoin = localized
    ? sql`JOIN ${sql.identifier(source.document.name)} AS published_parent ON published_parent.id = p.id` : sql``
  const changed = sql`(${sharedChanged} OR ${localizedChanged})`
  return sql`EXISTS (SELECT 1 FROM ${sql.identifier(published.name)} AS published ${sharedJoin} WHERE published.published_at IS NOT NULL AND ${match}
    AND ${value === 'modified' ? changed : sql`NOT ${changed}`})`
}

type FilterView = Pick<Parameters<DatabaseOperations['findDocuments']>[0], 'locale' | 'stage' | 'preview' | 'previewChain'>

function filterSource(model: PostgresModelSchema, input: FilterView, includeMissing = false): SQL {
  const localized = !!model.localized
  const locale = input.locale
  const join = includeMissing ? sql`LEFT JOIN` : sql`INNER JOIN`
  const parents = input.preview?.length ? releaseSource(model, false, input.preview) : documentSource(model, locale, input.stage)
  const translations = localized && (input.preview?.length ? releaseSource(model, true, input.preview) : localizedSource(model, input.stage))
  const chain = input.previewChain
  return !translations ? sql` FROM ${parents} AS p` : chain && chain.length > 1
    ? sql` FROM ${parents} AS p INNER JOIN LATERAL (
        SELECT candidate.* FROM ${translations} candidate WHERE candidate.parent_id = p.id AND candidate.locale = ANY(${textArray(chain)})
        ORDER BY array_position(${textArray(chain)}, candidate.locale) LIMIT 1
      ) AS l ON TRUE`
    : sql` FROM ${parents} AS p ${join} ${translations} AS l ON l.parent_id = p.id AND l.locale = ${locale}`
}

function referenceSql(test: Extract<DatabasePredicate, { kind: 'reference' }>, owner: PostgresModelSchema,
  models: ModelMap, view: FilterView): SQL {
  const target = getModel(models, test.target)
  const { visibility } = test
  let edges: SQL
  if (test.many) {
    const relation = owner.relations.find(item => item.field.path === test.field)
    if (!relation) throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing relationship mapping.')
    const row = test.localized ? sql`l` : sql`p`
    const links = owner.model.publishing && owner.revisionTable && (view.stage !== 'published' || view.preview?.length)
      ? sql`(${row}.__draft_links -> ${test.field}::text)` : sql`NULL::jsonb`
    edges = sql`SELECT target_id FROM ${sql.identifier(relation.name)} WHERE source_id = ${row}.id AND ${links} IS NULL
      UNION ALL SELECT jsonb_array_elements_text(${links})`
  } else {
    edges = sql`SELECT ${queryColumn(owner, test.field.split('.'), test.localized)} AS target_id`
  }
  // Resolve the outer edge before binding p/l again for the target, including self-references.
  const nested = (node: DatabasePredicate) => predicateSql(node, target, () => {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Unsupported reference status predicate.')
  }, models, visibility)
  const access = visibility.access === false ? sql`FALSE` : visibility.access ? nested(visibility.access) : sql`TRUE`
  const inner = nested(test.predicates[0])
  const match = test.quantifier === 'every' ? sql`(${inner}) IS NOT TRUE` : inner
  const exists = sql`EXISTS (SELECT 1 FROM (${edges}) edge WHERE EXISTS (
    SELECT 1 ${filterSource(target, visibility)} WHERE p.id = edge.target_id AND ${activeContent(test.target, sql`p.id`)}
      AND (${access}) AND (${match})))`
  return test.quantifier === 'some' ? exists : sql`NOT ${exists}`
}

function predicateSql(predicate: DatabasePredicate, model: PostgresModelSchema,
  status: (field: '$publication' | '$translation', value: unknown) => SQL, models: ModelMap, view: FilterView): SQL {
  if (predicate.kind === 'reference') return referenceSql(predicate, model, models, view)
  if ('predicates' in predicate) {
    if (predicate.kind === 'not') return sql`NOT (${predicateSql(predicate.predicates[0], model, status, models, view)})`
    const children = predicate.predicates.map(child => predicateSql(child, model, status, models, view))
    if (children.length === 0) throw new OperationError('DATABASE_OPERATION_ERROR', `Empty ${predicate.kind.toUpperCase()} query group.`)
    return sql`(${sql.join(children, sql.raw(predicate.kind === 'and' ? ' AND ' : ' OR '))})`
  }
  const key = predicate.path[0]
  if (key === '$publication' || key === '$translation') return sql`(${status(key, predicate.value)})`
  return conditionSql(predicate, model)
}

function protectedCondition(model: PostgresModelSchema, condition: DatabasePredicateCondition, alias: string) {
  if (!model.protection) return
  const table = condition.localized ? model.localized : model.document
  const columns = table?.columns.filter(c => c.fieldPath?.join('.') === condition.path.join('.'))
  if (!columns?.some(c => c.encrypted)) return
  const { operator, value } = condition
  if (operator === 'isNull') return
  const lookup = columns.find(c => c.lookup)
  if (!lookup || !['eq','ne','in','notIn'].includes(operator)) throw new OperationError('QUERY_VALIDATION_ERROR', 'Encrypted fields support indexed equality only.')
  const token = (input: unknown) => input === null ? null : exactToken(model, lookup, input)
  const operand = Array.isArray(value) ? value.map(token) : token(value)
  return filterConditionSql(sql`${sql.identifier(alias)}.${sql.identifier(lookup.name)}`, operator, operand)
}

function conditionSql(condition: DatabasePredicateCondition, model: PostgresModelSchema): SQL {
  const exact = protectedCondition(model, condition, condition.localized ? 'l' : 'p')
  return exact ?? filterConditionSql(queryColumn(model, condition.path, condition.localized), condition.operator, condition.value)
}

function queryColumn(model: PostgresModelSchema, path: readonly string[], localized: boolean): SQL {
  if (path.length === 1 && path[0] === 'updatedAt' && model.localized) {
    return sql`GREATEST(p.${sql.identifier('updated_at')}, l.${sql.identifier('updated_at')})`
  }
  const alias = localized ? 'l' : 'p'
  const physical = path.length === 1 && path[0] === 'id'
    ? 'id'
    : path.length === 1 && path[0] === 'createdAt'
      ? 'created_at'
      : path.length === 1 && path[0] === 'updatedAt'
        ? 'updated_at'
        : (localized ? model.localized : model.document)?.columns.find(column => column.fieldPath?.join('.') === path.join('.'))?.name
  if (!physical) throw new OperationError('DATABASE_OPERATION_ERROR', `No physical field maps to "${model.model.id}.${path.join('.')}".`)
  return sql`${sql.identifier(alias)}.${sql.identifier(physical)}`
}

function sortColumn(model: PostgresModelSchema, sort: DatabaseSort): SQL {
  if (sort.path.length === 1 && sort.path[0] === 'updatedAt' && model.localized) return sql`GREATEST(p.${sql.identifier('updated_at')}, l.${sql.identifier('updated_at')})`
  return queryColumn(model, sort.path, sort.localized)
}



async function storedDocument(executor: Executor, modelName: string, model: PostgresModelSchema, table: PhysicalTable, row: Record<string, unknown>, relationValues?: RelationValues): Promise<StoredDocument> {
  return { model: modelName, id: String(row.id), data: await extractData(executor, model, table, row, relationValues), createdAt: timestampValue(row.created_at), updatedAt: timestampValue(row.updated_at), ...(row.version !== undefined ? { version: Number(row.version) } : {}), ...(row.published_at != null ? { publishedAt: timestampValue(row.published_at) } : {}) }
}

async function storedLocalized(executor: Executor, modelName: string, model: PostgresModelSchema, table: PhysicalTable, row: Record<string, unknown>, relationValues?: RelationValues): Promise<StoredLocalizedDocument> {
  return { model: modelName, id: String(row.id), parentId: String(row.parent_id), locale: String(row.locale), data: await extractData(executor, model, table, row, relationValues), createdAt: timestampValue(row.created_at), updatedAt: timestampValue(row.updated_at), ...(row.version !== undefined ? { version: Number(row.version) } : {}), ...(row.published_at != null ? { publishedAt: timestampValue(row.published_at) } : {}) }
}

async function storedResult(executor: Executor, modelName: string, model: PostgresModelSchema, parent: Record<string, unknown>, localized?: Record<string, unknown>, relationValues?: RelationValues): Promise<StoredDocumentResult> {
  const document = await storedDocument(executor, modelName, model, model.document, parent, relationValues)
  return localized && model.localized
    ? { document, localeDocument: await storedLocalized(executor, modelName, model, model.localized, localized, relationValues) }
    : { document }
}

async function extractData(executor: Executor, model: PostgresModelSchema, table: PhysicalTable, row: Record<string, unknown>, relationValues?: RelationValues): Promise<DocumentData> {
  const output: Record<string, JsonValue> = {}
  const omitted = Array.isArray(row.__draft_omitted) ? new Set(row.__draft_omitted) : undefined
  for (const column of table.columns) {
    if (!column.fieldPath || column.measurementBase || column.lookup) continue
    const value = row[column.name]
    if (value !== undefined && !omitted?.has(column.name)) setPath(output, column.fieldPath, column.encrypted && value !== null
      ? openField(model, column, String(row.parent_id ?? row.id), row.locale == null ? undefined : String(row.locale), value).value
      : normalizeReturnedValue(value))
  }
  for (const relation of model.relations) {
    if (relation.sourceTable !== table.name) continue
    if (isRecord(row.__draft_links) && Object.hasOwn(row.__draft_links, relation.field.path)) {
      const value = row.__draft_links[relation.field.path]
      setPath(output, relation.path, Array.isArray(value) ? value.map(String) : [])
      continue
    }
    const ids = relationValues
      ? [...(relationValues.get(relation.name)?.get(String(row.id)) ?? [])]
      : rowsOf(await executor.execute(sql`SELECT ${sql.identifier('target_id')} FROM ${sql.identifier(relation.name)} WHERE ${sql.identifier('source_id')} = ${String(row.id)} ORDER BY ${sql.identifier('position')}`)).map(target => String(target.target_id))
    setPath(output, relation.path, ids)
  }
  return output
}

function flattenDocumentData(fields: readonly CompiledField[], input: DocumentData, scope: Scope): { values: Map<string, JsonValue>; relations: Map<string, readonly string[]> } {
  if (!isRecord(input)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Document data must be an object.')
  const known = new Set(fields.map(field => field.name))
  for (const key of Object.keys(input)) if (!known.has(key)) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown document field "${key}".`)
  const values = new Map<string, JsonValue>()
  const relations = new Map<string, readonly string[]>()
  for (const field of fields) if (Object.hasOwn(input, field.name)) flattenFieldValue(field, input[field.name]!, scope, values, relations)
  return { values, relations }
}

function flattenFieldValue(field: CompiledField, value: JsonValue, scope: Scope, values: Map<string, JsonValue>, relations: Map<string, readonly string[]>): void {
  if (field.type === 'group') {
    if (!isRecord(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Group field "${field.path}" must be an object.`)
    const children = field.fields ?? []
    const known = new Set(children.map(child => child.name))
    for (const key of Object.keys(value)) if (!known.has(key)) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown nested field "${field.path}.${key}".`)
    for (const child of children) if (Object.hasOwn(value, child.name)) flattenFieldValue(child, value[child.name]!, scope, values, relations)
    return
  }
  if (field.localized !== (scope === 'localized')) throw new OperationError('DATABASE_OPERATION_ERROR', `Field "${field.path}" belongs in the ${field.localized ? 'localized' : 'parent'} document, not this write.`)
  if (field.type === 'relationship' && field.hasMany) {
    if (!Array.isArray(value) || !value.every(target => typeof target === 'string')) throw new OperationError('DATABASE_OPERATION_ERROR', `Relationship "${field.path}" must be an array of document IDs.`)
    for (const target of value) assertTypeId(target, 'doc')
    relations.set(pathKey(field.path.split('.')), value as readonly string[])
    return
  }
  let normalized = value
  if (field.type === 'relationship') {
    if (value !== null) {
      if (typeof value !== 'string') throw new OperationError('DATABASE_OPERATION_ERROR', `Relationship "${field.path}" must be a document ID or null.`)
      assertTypeId(value, 'doc')
    }
  } else if (field.type === 'array') normalized = normalizeArray(field, value)
  else if (field.type === 'blocks') normalized = normalizeBlocks(field, value)
  else validateScalar(field, value)
  values.set(pathKey(field.path.split('.')), normalized)
}

function normalizeArray(field: CompiledField, value: JsonValue): JsonValue {
  if (value === null) return null
  if (!Array.isArray(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array field "${field.path}" must be an array (received ${value === null ? 'null' : typeof value}).`)
  if (value.length < (field.minRows ?? 0) || (field.maxRows !== undefined && value.length > field.maxRows)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array field "${field.path}" is outside its configured row limits.`)
  const ids = new Set<string>()
  return value.map((item, index) => {
    if (!isRecord(item)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array item ${index} at "${field.path}" must be an object.`)
    const id = typeof item.id === 'string' ? item.id : createArrayItemId()
    assertTypeId(id, 'itm')
    if (ids.has(id)) throw new OperationError('DATABASE_OPERATION_ERROR', `Array field "${field.path}" has duplicate item id "${id}".`)
    ids.add(id)
    return { ...normalizeStructuredRecord(field.fields ?? [], item, `${field.path}[${id}]`, new Set(['id'])), id }
  })
}

function normalizeBlocks(field: CompiledField, value: JsonValue): JsonValue {
  if (value === null) return null
  if (!Array.isArray(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Blocks field "${field.path}" must be an array.`)
  if (value.length < (field.minRows ?? 0) || (field.maxRows !== undefined && value.length > field.maxRows)) throw new OperationError('DATABASE_OPERATION_ERROR', `Blocks field "${field.path}" is outside its configured block limits.`)
  const validTypes = new Map((field.blocks ?? []).map(block => [block.id, block]))
  const ids = new Set<string>()
  return value.map((block, index) => {
    if (!isRecord(block) || typeof block.type !== 'string' || !validTypes.has(block.type)) throw new OperationError('DATABASE_OPERATION_ERROR', `Block ${index} at "${field.path}" has an unknown type.`)
    const id = typeof block.id === 'string' ? block.id : createBlockInstanceId()
    assertTypeId(id, 'blk')
    if (ids.has(id)) throw new OperationError('DATABASE_OPERATION_ERROR', `Blocks field "${field.path}" has duplicate instance id "${id}".`)
    ids.add(id)
    const definition = validTypes.get(block.type)!
    return { ...normalizeStructuredRecord(definition.fields, block, `${field.path}{${block.type}}[${id}]`, new Set(['id', 'type'])), id, type: block.type }
  })
}

function normalizeStructuredRecord(fields: readonly CompiledField[], input: Readonly<Record<string, unknown>>, path: string, excluded: ReadonlySet<string> = new Set()): Record<string, JsonValue> {
  const allowed = new Set([...fields.map(field => field.name), ...excluded])
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new OperationError('DATABASE_OPERATION_ERROR', `Unknown nested value "${path}.${key}".`)
  const output: Record<string, JsonValue> = {}
  for (const field of fields) {
    if (!Object.hasOwn(input, field.name)) continue
    output[field.name] = normalizeNestedValue(field, input[field.name], `${path}.${field.name}`)
  }
  return output
}

function normalizeNestedValue(field: CompiledField, value: unknown, path: string): JsonValue {
  // Domain validation happens before the adapter checks the storage shape.
  if (field.type === 'relationship') {
    if (value === null) return null
    const ids = field.hasMany ? value : [value]
    if (!Array.isArray(ids)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Expected reference IDs at ' + path)
    for (const id of ids) assertTypeId(id, 'doc')
    return field.hasMany ? ids : ids[0]
  }
  if (field.dataType === 'json' || field.dataType === 'richText') {
    if (!isJsonDatabaseValue(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${path}" must be JSON.`)
    return value
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || Array.isArray(value)) {
    if (field.type === 'group') {
      if (!isRecord(value)) throw new OperationError('DATABASE_OPERATION_ERROR', `Group value "${path}" must be an object.`)
      return normalizeStructuredRecord(field.fields ?? [], value, path)
    }
    if (field.type === 'array') return normalizeArray(field, value as JsonValue)
    if (field.type === 'blocks') return normalizeBlocks(field, value as JsonValue)
    validateScalar(field, value as JsonValue)
    return value as JsonValue
  }
  if (field.type === 'group' && isRecord(value)) return normalizeStructuredRecord(field.fields ?? [], value, path)
  throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${path}" cannot be stored in this structure.`)
}

function validateScalar(field: CompiledField, value: JsonValue): void {
  if (value === null) return
  const valid = field.dataType === 'string' ? typeof value === 'string'
    : field.dataType === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : field.dataType === 'bigInteger' || field.dataType === 'decimal' ? typeof value === 'string'
      : field.dataType === 'boolean' ? typeof value === 'boolean'
        : field.dataType === 'date' ? typeof value === 'string' && isDate(value)
      : field.dataType === 'datetime' ? typeof value === 'string' && isDateTime(value)
            : field.dataType === 'json' || field.dataType === 'richText' ? isJsonDatabaseValue(value)
              : false
  if (!valid) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" does not match logical type "${field.dataType}".`)
  if (field.type === 'select' && !field.resolveOptions && typeof value === 'string' && !field.options?.some(option => option.value === value)) {
    throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" is not a configured select option.`)
  }
  if (typeof value === 'string') {
    if (field.minLength !== undefined && value.length < field.minLength) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" is shorter than minLength.`)
    if (field.maxLength !== undefined && value.length > field.maxLength) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" exceeds maxLength.`)
  }
  if (typeof value === 'number') {
    if (field.min !== undefined && value < field.min) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" is below min.`)
    if (field.max !== undefined && value > field.max) throw new OperationError('DATABASE_OPERATION_ERROR', `Value at "${field.path}" exceeds max.`)
  }
}

function isJsonDatabaseValue(value: unknown, active = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (active.has(value)) return false
  active.add(value)
  const valid = Array.isArray(value)
    ? value.every(child => isJsonDatabaseValue(child, active))
    : Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
      ? Object.values(value).every(child => isJsonDatabaseValue(child, active))
      : false
  active.delete(value)
  return valid
}

function databaseParameter(value: JsonValue, column: PhysicalColumn, model: PostgresModelSchema, document: string, locale: string | undefined): SQL {
  // A missing value must satisfy IS NULL in writable views. Keep nested JSON nulls intact.
  if (value === null) return sql`NULL`
  if (column.encrypted || column.lookup) return sql`${sealField(model, column, document, locale, value)}::bytea`
  if (column.measurementBase) return sql`${measurementKey(value, column.measurementBase)}::numeric`
  return column.dataType === 'jsonb' ? sql`${JSON.stringify(value)}::jsonb` : sql`${value}`
}

function normalizeReturnedValue(value: unknown): JsonValue {
  if (value instanceof Date) return value.toISOString()
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map(normalizeReturnedValue)
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalizeReturnedValue(child)]))
  throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL returned a value that cannot be represented in the compiled schema.')
}

function setPath(target: Record<string, JsonValue>, path: readonly string[], value: JsonValue): void {
  let current = target
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index]!
    const existing = current[key]
    if (!isRecord(existing)) current[key] = {}
    current = current[key] as Record<string, JsonValue>
  }
  current[path.at(-1)!] = value
}

function getModel(models: ReadonlyMap<string, PostgresModelSchema>, id: string): PostgresModelSchema {
  const model = models.get(id)
  if (!model) throw new ModelNotFoundError(id)
  return model
}

function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::text[]`
  return sql`ARRAY[${sql.join(values.map(value => sql`${value}`), sql`, `)}]::text[]`
}

function revisionMetadata(row: Record<string, unknown>): Omit<import('aonida/database').RevisionRecord, 'snapshot'> {
  return {
    id: String(row.id), model: String(row.model ?? ''), documentId: String(row.document_id),
    ...(typeof row.locale === 'string' ? { locale: row.locale } : {}), operation: String(row.operation), ...(typeof row.operation_id === 'string' ? { operationId: row.operation_id } : {}),
    version: Number(row.version), createdAt: timestampValue(row.created_at),
  }
}

function revisionRow(model: PostgresModelSchema, row: Record<string, unknown>): import('aonida/database').RevisionRecord {
  const snapshot = normalizeReturnedValue(transformSnapshot(model, String(row.document_id), row.locale == null ? undefined : String(row.locale), row.snapshot, 'open'))
  if (!isRecord(snapshot)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Revision snapshot is not a JSON object.')
  return { ...revisionMetadata(row), snapshot }
}

function operationRow(row: Record<string, unknown>): StoredOperationRecord {
  const changes = normalizeReturnedValue(row.changes)
  if (!Array.isArray(changes)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Operation changes are not a JSON array.')
  const actorType = String(row.actor_type)
  if (!['user', 'system', 'integration', 'unknown'].includes(actorType)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Operation actor type is invalid.')
  const source = String(row.source)
  if (!['studio', 'local-api', 'system'].includes(source)) throw new OperationError('DATABASE_OPERATION_ERROR', 'Operation source is invalid.')
  const changedFields = row.changed_fields
  const revisionReferences = row.revision_references
  return {
    id: String(row.id), operationId: String(row.operation_id), correlationId: String(row.correlation_id), action: String(row.action),
    actorType: actorType as StoredOperationRecord['actorType'], ...(typeof row.actor_id === 'string' ? { actorId: row.actor_id } : { actorId: null }),
    source: source as StoredOperationRecord['source'], resourceType: String(row.resource_type), ...(typeof row.resource_model === 'string' ? { resourceModel: row.resource_model } : {}), resourceId: String(row.resource_id),
    ...(typeof row.locale === 'string' ? { locale: row.locale } : {}), ...(typeof row.scope === 'string' ? { scope: row.scope as NonNullable<StoredOperationRecord['scope']> } : {}),
    ...(typeof row.version_before === 'number' ? { versionBefore: row.version_before } : {}), ...(typeof row.version_after === 'number' ? { versionAfter: row.version_after } : {}),
    changedFields: Array.isArray(changedFields) ? changedFields.map(String) : [], changes: changes as JsonValue[],
    revisionReferences: Array.isArray(revisionReferences) ? revisionReferences.map(String) : [], createdAt: timestampValue(row.created_at),
  }
}

function getLocalizedTable(model: PostgresModelSchema): PhysicalTable {
  if (!model.localized) throw new OperationError('DATABASE_OPERATION_ERROR', `Model "${model.model.id}" has localization disabled.`)
  return model.localized
}

async function assertLocale(localization: import('aonida/database').LocalizationDatabaseOperations, locale: string): Promise<void> {
  const state = await localization.read()
  if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project and register a content locale before localized operations.')
  if (!state.locales.some(item => item.code === locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not registered.`)
}

function assertModelLocaleAllowed(model: import('aonida/database').CompiledModel,
  state: import('aonida/database').ProjectLocalizationState, locale: string): void {
  if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project and register a content locale before localized operations.')
  if (!state.locales.some(item => item.code === locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not registered.`)
  if (!effectiveModelLocales(model, state).includes(locale)) {
    throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not selected for model "${model.id}".`, { errorReason: 'localeNotSupported' })
  }
}

/** Content writers and policy changes share the same lock order: project, model policy, locale. */
async function assertLocaleAllowed(localization: import('aonida/database').LocalizationDatabaseOperations,
  model: import('aonida/database').CompiledModel, locale: string): Promise<void> {
  await localization.lockConfiguration(false)
  await localization.lockModelLocalePolicy(model.id, false)
  await localization.lockLocale(locale, false)
  assertModelLocaleAllowed(model, await localization.read(), locale)
}

function assertTypeId(value: string, prefix: 'doc' | 'loc' | 'itm' | 'blk'): void {
  if (prefix === 'doc' ? !isDocumentId(value) : !new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`).test(value)) throw new OperationError('INVALID_DOCUMENT_ID', `Expected a valid TypeID with the "${prefix}" prefix.`)
}

function pathKey(path: readonly string[]): string { return path.join('.') }
function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}
function isDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value))
}

function asRow(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new OperationError('DATABASE_OPERATION_ERROR', 'PostgreSQL returned an invalid document row.')
  return value
}
