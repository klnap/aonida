import type {
  DatabaseOperations,
  DatabaseTransaction,
  StoredOperationRecord,
} from '../database/types.js'
import type { CompiledField, CompiledModel } from '../models/schema.js'
import type { JsonValue } from '../models/types.js'
import type { RevisionRecord } from '../../../modules/content/persistence.js'
import type {
  ActivityRecord,
  RevisionCheckpoint,
  RevisionDocument,
  RevisionQueryInput,
} from '../../../modules/content/types.js'
import { createRevisionId } from '../models/identity.js'
import { cloneData, composeDocument, contentData, isRecord } from './model-data.js'

export async function recordRevision(
  connection: DatabaseTransaction,
  definition: CompiledModel,
  documentId: string,
  locale: string | undefined,
  operation: string,
  version: number,
  snapshot: Readonly<Record<string, JsonValue>>,
  operationId?: string,
  status: 'draft' | 'historical' = [
    'create',
    'createLocale',
    'save',
    'draft',
    'autosave',
    'restoreRevision',
  ].includes(operation)
    ? 'draft'
    : 'historical',
): Promise<void> {
  const model = definition.id
  if (!definition.publishing && !definition.lifecycle.revisions) return
  let base: Readonly<Record<string, JsonValue>> | undefined
  if (definition.publishing && !definition.lifecycle.revisions) {
    if (operation === 'unpublish') base = snapshot
    else if (status === 'draft' && operation !== 'create' && operation !== 'createLocale') {
      const current = await (locale
        ? connection.getDocumentWithLocale({ model, id: documentId, locale, stage: 'published' })
        : connection
            .getDocument({ model, id: documentId, stage: 'published' })
            .then((document) => document && { document }))
      if (current) base = contentData(definition, composeDocument(definition, current))
    }
  }
  await connection.insertRevision({
    status: definition.publishing ? status : 'historical',
    ...(base ? { base } : {}),
    id: createRevisionId(),
    model,
    documentId,
    ...(locale ? { locale } : {}),
    operation,
    version,
    snapshot: cloneData(snapshot),
    createdAt: new Date().toISOString(),
    ...(operationId ? { operationId } : {}),
  })
}

// Call only after filtering the page and its count by record and locale access.
export async function summarizeRevisions(
  connection: DatabaseOperations,
  input: RevisionQueryInput,
  records: readonly Omit<RevisionRecord, 'snapshot'>[],
  limit: number,
): Promise<readonly RevisionDocument[]> {
  const summaries = records.map(revisionSummary)
  if (!input.includeSummaries || !summaries.length) return summaries
  const operationIds = [
    ...new Set(records.flatMap((revision) => (revision.operationId ? [revision.operationId] : []))),
  ]
  const [activity, checkpoints] = await Promise.all([
    operationIds.length
      ? connection.listOperationRecords({
          resourceType: 'document',
          resourceModel: input.model,
          resourceId: input.id,
          operationIds,
          limit: 100,
          offset: 0,
        })
      : undefined,
    connection.listOperationRecords({
      resourceType: 'revision-checkpoint',
      resourceModel: input.model,
      action: 'revision.checkpoint',
      latestForResourceIds: summaries.map((summary) => summary.id),
      limit,
      offset: 0,
    }),
  ])
  const metadata = new Map(
    activity?.docs.flatMap((record) =>
      record.revisionReferences.map((id) => [id, record] as const),
    ),
  )
  const named = new Map(checkpoints.docs.map((record) => [record.resourceId, record] as const))
  const docs = summaries.map((summary) => {
    const record = metadata.get(summary.id)
    const marker = named.get(summary.id)
    const checkpoint = readCheckpoint(marker)
    const changedFields = record?.changes.flatMap((change) => {
      if (!isRecord(change) || !isRecord(change.scope) || !Array.isArray(change.path)) return []
      if (
        change.scope.shared !== true &&
        (!summary.locale || change.scope.locale !== summary.locale)
      )
        return []
      return [
        change.path
          .flatMap((part) => (isRecord(part) && typeof part.name === 'string' ? [part.name] : []))
          .join('.'),
      ]
    })
    return {
      ...summary,
      ...(record?.actorId ? { actorId: record.actorId } : {}),
      ...(changedFields ? { changedFields: [...new Set(changedFields.filter(Boolean))] } : {}),
      ...(checkpoint ? { checkpoint } : {}),
    }
  })
  return docs
}

export function readCheckpoint(
  record: { readonly changes: readonly JsonValue[]; readonly createdAt: string } | undefined,
): RevisionCheckpoint | null {
  const value = record?.changes[0]
  if (!record || !isRecord(value) || typeof value.name !== 'string') return null
  return {
    name: value.name,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : record.createdAt,
    ...(typeof value.creator === 'string' ? { creator: value.creator } : {}),
  }
}

function revisionSummary(revision: Omit<RevisionRecord, 'snapshot'>): RevisionDocument {
  return {
    id: revision.id,
    model: revision.model,
    documentId: revision.documentId,
    ...(revision.locale ? { locale: revision.locale } : {}),
    operation: revision.operation,
    version: revision.version,
    createdAt: revision.createdAt,
  }
}

export function activitySummary(record: StoredOperationRecord): ActivityRecord {
  return {
    id: record.id,
    operationId: record.operationId,
    ...(record.correlationId ? { correlationId: record.correlationId } : {}),
    action: record.action,
    actor: {
      type: record.actorType,
      ...(record.actorId !== undefined ? { id: record.actorId } : {}),
    },
    source: record.source,
    resource: {
      type: record.resourceType,
      ...(record.resourceModel ? { model: record.resourceModel } : {}),
      id: record.resourceId,
    },
    ...(record.locale ? { locale: record.locale } : {}),
    ...(record.scope ? { scope: record.scope } : {}),
    ...(record.versionBefore !== undefined ? { versionBefore: record.versionBefore } : {}),
    ...(record.versionAfter !== undefined ? { versionAfter: record.versionAfter } : {}),
    changedFields: record.changedFields,
    changes: record.changes,
    revisionReferences: record.revisionReferences,
    createdAt: record.createdAt,
  }
}

export function redactOperationChanges(
  changes: readonly JsonValue[],
  paths: readonly string[],
): readonly JsonValue[] {
  if (!paths.length) return JSON.parse(JSON.stringify(changes)) as readonly JsonValue[]
  return changes.map((change) => {
    if (!isRecord(change) || !Array.isArray(change.path)) return change
    const fieldPath = change.path
      .flatMap((segment) =>
        isRecord(segment) && segment.type === 'field' && typeof segment.name === 'string'
          ? [segment.name]
          : [],
      )
      .join('.')
    // A group change may contain a hidden leaf, and a leaf may belong to a hidden group.
    if (
      fieldPath &&
      !paths.some(
        (path) =>
          path === fieldPath ||
          fieldPath.startsWith(`${path}.`) ||
          path.startsWith(`${fieldPath}.`),
      )
    )
      return change
    return { ...change, before: { kind: 'redacted' }, after: { kind: 'redacted' } } as JsonValue
  })
}

function unavailableHistoricalPaths(
  fields: readonly CompiledField[],
  values: Readonly<Record<string, JsonValue>>,
  base = '',
): string[] {
  return Object.entries(values).flatMap(([name, value]) => {
    const path = base ? `${base}.${name}` : name
    const field = fields.find((candidate) => candidate.name === name)
    if (!field) return [path]
    if (!field.trackChanges) return []
    if (field.type === 'group' && isRecord(value))
      return unavailableHistoricalPaths(field.fields ?? [], value, path)
    if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value))
      return value.flatMap((item) => {
        if (!isRecord(item)) return []
        const nested =
          field.type === 'blocks'
            ? field.blocks?.find((block) => block.id === item.type)?.fields
            : field.fields
        const itemPath = `${path}[${typeof item.id === 'string' ? item.id : 'unidentified'}]`
        if (!nested) return [itemPath]
        const content = Object.fromEntries(
          Object.entries(item).filter(
            ([key]) => key !== 'id' && (field.type !== 'blocks' || key !== 'type'),
          ),
        )
        return unavailableHistoricalPaths(nested, content, itemPath)
      })
    return []
  })
}

function redactHistorySnapshot(
  fields: readonly CompiledField[],
  snapshot: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  const redact = (
    definitions: readonly CompiledField[],
    values: Readonly<Record<string, JsonValue>>,
  ): Record<string, JsonValue> => {
    const result: Record<string, JsonValue> = {}
    for (const field of definitions) {
      if (!field.trackChanges || !Object.hasOwn(values, field.name)) continue
      const value = values[field.name]!
      if (field.type === 'group' && isRecord(value))
        result[field.name] = redact(field.fields ?? [], value)
      else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
        result[field.name] = value.map((item) => {
          if (!isRecord(item)) return item
          const nested =
            field.type === 'blocks'
              ? field.blocks?.find((block) => block.id === item.type)?.fields
              : field.fields
          if (field.type === 'blocks' && !nested) return { id: item.id!, type: item.type! }
          return nested
            ? {
                ...redact(nested, item),
                id: item.id!,
                ...(field.type === 'blocks' ? { type: item.type! } : {}),
              }
            : item
        })
      } else result[field.name] = value
    }
    return result
  }
  return redact(fields, snapshot)
}

export function revisionDetail(
  fields: readonly CompiledField[],
  revision: RevisionRecord,
): RevisionDocument {
  return {
    ...revisionSummary(revision),
    snapshot: cloneData(redactHistorySnapshot(fields, revision.snapshot)),
    unavailablePaths: unavailableHistoricalPaths(fields, revision.snapshot),
  }
}
