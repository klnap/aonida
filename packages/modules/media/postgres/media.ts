import { transformSnapshot } from 'aonida/database/postgres/result'
import { databaseWindow } from 'aonida/database/postgres/pagination'
import { documentSource, localizedSource } from 'aonida/database/postgres/document-source'
import { metadataSearch, postgresMediaCatalog } from './media-catalog.js'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { filterConditionSql } from 'aonida/database/postgres/filter-condition'
import { OperationError } from "aonida/errors"
import { extractMediaReferences } from 'aonida/database'
import type { DatabaseMediaOperations, DatabasePredicate, DocumentData, DocumentReference, MediaObjectRecord, MediaRenditionRecord, MediaUploadIntentRecord } from 'aonida/database'
import type { PhysicalTable, PostgresModelSchema } from 'aonida/database/postgres'

type Row = Record<string, unknown>
type ReadData = (executor: Executor, model: PostgresModelSchema, table: PhysicalTable, row: Row) => Promise<DocumentData>

export function postgresMedia(db: Executor, models: ReadonlyMap<string, PostgresModelSchema>, readData: ReadData,
  tagPredicate: Parameters<typeof postgresMediaCatalog>[3], readWindow: <T>(run: (tx: Executor) => Promise<T>) => Promise<T>,
  releasePins: Parameters<typeof postgresMediaCatalog>[4]) {
  const uploads = new Set([...models.values()].filter(entry => entry.model.upload).map(entry => entry.model.id))
  const fingerprint = JSON.stringify([2, ...[...models.values()].map(entry => entry.model)])
  // Native field rows also store the value of legacy weak relationships. Their
  // presence proves the link was saved, but only a strong occurrence pins bytes.
  const weakFields: SQL[] = []
  for (const { model } of models.values()) {
    function collect(fields: typeof model.fields) {
      for (const field of fields) {
        if (field.type === 'relationship' && field.weak && field.relationTo && uploads.has(field.relationTo)) {
          weakFields.push(sql`(owner_model=${model.id} AND field=${field.path} AND asset_model=${field.relationTo})`)
        }
        if (field.fields) collect(field.fields)
      }
    }
    collect(model.fields)
  }
  const strongUses = weakFields.length
    ? sql`AND (scope IN ('working', 'published') AND (${sql.join(weakFields, sql` OR `)})) IS NOT TRUE`
    : sql``

  const canReference = (model: PostgresModelSchema) => {
    const visit = (fields: PostgresModelSchema['model']['fields']): boolean => fields.some(field =>
      field.type === 'assetUsage' || field.type === 'richText' || field.type === 'link' ||
      (field.type === 'relationship' && uploads.has(field.relationTo ?? '')) ||
      visit(field.fields ?? []) || field.blocks?.some(block => visit(block.fields)))
    return visit(model.model.fields)
  }

  const writeReferences = async (model: PostgresModelSchema, ownerId: string, scope: string, recordId: string, locale: string, data: unknown, captureSource = false): Promise<number> => {
    // Index every declared identity, including unavailable assets retained in draft or historical content.
    // The Operations Engine validates additions and public availability before commit.
    const refs = extractMediaReferences(model.model, data, uploads)
    const values = refs.map(reference => sql`(${reference.model}, ${reference.assetId}, ${model.model.id}, ${ownerId}, ${scope}, ${recordId}, ${locale}, ${reference.path})`)
    for (let offset = 0; offset < values.length; offset += 500) {
      await db.execute(sql`INSERT INTO public.media_reference (asset_model, asset_id, owner_model, owner_id, scope, record_id, locale, path)
        VALUES ${sql.join(values.slice(offset, offset + 500), sql`, `)} ON CONFLICT DO NOTHING`)
    }
    // Only the original revision transaction knows the active source. A rebuild
    // must never attribute today's bytes to an earlier revision.
    if (captureSource && refs.length) {
      await db.execute(sql`UPDATE public.media_reference r
        SET source_version = asset.file->'inspection'->>'sourceVersion'
        FROM public.media asset
        WHERE r.owner_model=${model.model.id} AND r.owner_id=${ownerId} AND r.scope='revision'
          AND r.record_id=${recordId} AND r.source_version IS NULL
          AND asset.model=r.asset_model AND asset.id=r.asset_id AND asset.state='ready'`)
    }
    return refs.length
  }

  const sync = async (entry: PostgresModelSchema, id?: string): Promise<number> => {
    if (!canReference(entry)) return 0
    const stages = [
      { model: entry, table: entry.document, scope: 'working', localized: false },
      { model: entry, table: entry.localized, scope: 'working', localized: true },
    ]
    if (entry.model.publishing) {
      stages.push({ model: entry, table: entry.document, scope: 'published', localized: false },
        { model: entry, table: entry.localized, scope: 'published', localized: true })
    }
    let count = 0
    for (const { model, table, scope, localized } of stages) {
      if (!table) continue
      const ownerColumn = localized ? 'parent_id' : 'id'
      const where = id ? sql`WHERE ${sql.identifier(ownerColumn)} = ${id}` : sql``
      const stage = scope === 'published' ? 'published' : 'draft'
      const source = localized ? localizedSource(entry, stage) : documentSource(entry, undefined, stage)
      for (const row of rows(await db.execute(sql`SELECT * FROM ${source} owner ${where}`))) {
        count += await writeReferences(entry, String(row[ownerColumn]), scope, String(row.id), String(row.locale ?? ''), await readData(db, model, table, row))
      }
    }
    return count
  }

  // Serialize ownership changes and last-owner deletion for provider-assigned keys.
  const lockKey = (storage: string, key: string) =>
    db.execute(sql`SELECT pg_advisory_xact_lock(741130, hashtext(${JSON.stringify([storage, key])}))`)

  const referenceState: NonNullable<DatabaseMediaOperations['referenceState']> = async input => {
    const [row] = rows(await db.execute(sql`
      SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM public.media_index_state WHERE id = 'references' AND schema = ${fingerprint})
          THEN 'unavailable'
        WHEN EXISTS (SELECT 1 FROM public.media_reference
          WHERE asset_model = ${input.model} AND asset_id = ${input.id} AND scope <> 'revision' ${strongUses})
          THEN 'active'
        WHEN EXISTS (SELECT 1 FROM public.media_reference
          WHERE asset_model = ${input.model} AND asset_id = ${input.id} AND scope = 'revision' ${strongUses}
            AND record_id IN (${releasePins()}))
          THEN 'active'
        WHEN EXISTS (SELECT 1 FROM public.media_reference
          WHERE asset_model = ${input.model} AND asset_id = ${input.id} AND scope = 'revision' ${strongUses})
          THEN 'historical'
        ELSE 'unused'
      END AS state`))
    return row?.state === 'active' || row?.state === 'historical' || row?.state === 'unused' ? row.state : 'unavailable'
  }

  const operations: DatabaseMediaOperations = {
    ...postgresMediaCatalog(db, models, fingerprint, tagPredicate, releasePins, strongUses),
    listCatalog: input => readWindow(tx => postgresMediaCatalog(tx, models, fingerprint, tagPredicate, releasePins, strongUses).listCatalog(input)),
    async invalidateIndex() {
      await operations.lockIndex()
      await db.execute(sql`DELETE FROM public.media_index_state WHERE id = 'references'`)
    },
    async lockIndex(mode) {
      await db.execute(mode === 'edit'
        ? sql`SELECT pg_advisory_xact_lock_shared(741129, 9)`
        : sql`SELECT pg_advisory_xact_lock(741129, 9)`)
      await db.execute(sql`DELETE FROM public.media_index_state WHERE id = 'references' AND schema <> ${fingerprint}`)
    },
    async syncDocument(input) {
      const model = models.get(input.model)!
      if (!canReference(model)) return
      await db.execute(sql`DELETE FROM public.media_reference WHERE owner_model = ${input.model} AND owner_id = ${input.id} AND scope <> 'revision' AND field IS NULL`)
      await sync(model, input.id)
    },
    async rebuildIndex() {
      await operations.lockIndex()
      let count = 0
      for (const model of models.values()) {
        // Disabled owners retain their references and still protect managed resources.
        await db.execute(sql`DELETE FROM public.media_reference WHERE owner_model = ${model.model.id} AND scope <> 'revision' AND field IS NULL`)
        count += await sync(model)
        if (!model.revisionTable || !canReference(model)) continue
        for (const row of rows(await db.execute(sql`SELECT id, document_id, locale, snapshot FROM ${sql.identifier(model.revisionTable)}`))) {
          count += await writeReferences(model, String(row.document_id), 'revision', String(row.id), String(row.locale ?? ''), transformSnapshot(model, String(row.document_id), row.locale == null ? undefined : String(row.locale), row.snapshot, 'open'))
        }
      }
      await db.execute(sql`INSERT INTO public.media_index_state (id, schema) VALUES ('references', ${fingerprint})
        ON CONFLICT (id) DO UPDATE SET schema = EXCLUDED.schema`)
      return count
    },
    referenceState,
    async retirementFingerprint(input) {
      // A review that exceeds the evidence budget stays incomplete.
      const [row] = rows(await db.execute(sql`
        WITH refs AS MATERIALIZED (
          SELECT owner_model, owner_id, scope, record_id, locale, path, source_version
          FROM public.media_reference WHERE asset_model=${input.model} AND asset_id=${input.id} ${strongUses}
          LIMIT 1001
        ), releases AS MATERIALIZED (
          SELECT release.id, release.version, release.status, release.created_by, item
          FROM public.cms_content_release release CROSS JOIN LATERAL jsonb_array_elements(release.entries) item
          WHERE release.status NOT IN ('completed','cancelled','archived')
            AND jsonb_typeof(item -> 'revisionIds') = 'array'
            AND EXISTS (SELECT 1 FROM refs WHERE scope='revision' AND (item -> 'revisionIds') ? refs.record_id)
          LIMIT 1001
        )
        SELECT CASE WHEN (SELECT count(*) FROM refs) > 1000 OR (SELECT count(*) FROM releases) > 1000 THEN NULL
          WHEN EXISTS (
            SELECT 1 FROM refs r WHERE r.scope='revision' AND (
              r.source_version IS NULL OR NOT EXISTS (
                SELECT 1 FROM public.media m WHERE m.model=${input.model} AND m.id=${input.id}
                  AND m.file->'inspection'->>'sourceVersion'=r.source_version
                UNION ALL
                SELECT 1 FROM public.media_source_versions v WHERE v.model=${input.model} AND v.asset_id=${input.id}
                  AND v.source_version=r.source_version
              )
            )
          ) THEN NULL
          ELSE md5(
            COALESCE((SELECT string_agg(jsonb_build_array(owner_model, owner_id, scope, record_id, locale, path, source_version)::text, ','
              ORDER BY owner_model, owner_id, scope, record_id, locale, path, source_version) FROM refs), '') || E'\\n' ||
            COALESCE((SELECT string_agg(jsonb_build_array(id, version, status, created_by, item)::text, ','
              ORDER BY id, item::text) FROM releases), '')
          ) END AS fingerprint
      `))
      return typeof row?.fingerprint === 'string' ? row.fingerprint : null
    },
    async checkDeletion(input) {
      const target = models.get(input.model)!
      await db.execute(sql`SELECT id FROM ${sql.identifier(target.document.name)} WHERE id = ${input.id} FOR UPDATE`)
      const state = await referenceState(input)
      if (state === 'unavailable') throw new OperationError('RELATIONSHIP_CONFLICT', 'Media deletion is disabled until the reference index is rebuilt for the current schema.', { errorReason: 'mediaReferenceIndexUnavailable' })
      if (state !== 'unused') throw new OperationError('RELATIONSHIP_CONFLICT', 'Asset is still referenced.', { errorReason: 'mediaDeleteReferences' })
    },
    async sharedKey({ model, id, storage, objectKey }, owner) {
      await lockKey(storage, objectKey)
      const rendition = typeof owner === 'object' ? owner.renditionId : null
      return rows(await db.execute(sql`SELECT 1 FROM public.media
          WHERE storage=${storage} AND COALESCE(object_key,id)=${objectKey}
            AND NOT (${owner === 'object'} AND model=${model} AND id=${id})
        UNION ALL SELECT 1 FROM public.media_source_versions
          WHERE storage=${storage} AND object_key=${objectKey}
            AND NOT (${owner === 'history'} AND model=${model} AND asset_id=${id})
        UNION ALL SELECT 1 FROM public.media_renditions
          WHERE storage=${storage} AND object_key=${objectKey}
            AND NOT (model=${model} AND asset_id=${id} AND rendition_id IS NOT DISTINCT FROM ${rendition})
        LIMIT 1`)).length > 0
    },
    async bindStagedSource(input, key) {
      await lockKey(input.storage, key)
      await db.execute(sql`UPDATE public.media SET object_key=${key}
        WHERE model=${input.model} AND id=${input.id} AND state='staged'`)
    },
    async archiveSource(input) {
      await lockKey(input.storage, input.objectKey)
      await db.execute(sql`INSERT INTO public.media_source_versions(model, asset_id, source_version, storage, object_key)
        VALUES (${input.model}, ${input.id}, ${input.version}, ${input.storage}, ${input.objectKey})`)
      // Pending derivatives cannot be served. The normal cleanup pass retries provider errors.
      await db.execute(sql`UPDATE public.media_renditions SET state='pending'
        WHERE model=${input.model} AND asset_id=${input.id} AND state='ready'`)
    },
    async retainedSources(input, limit) {
      const where = input ? sql`WHERE model=${input.model} AND asset_id=${input.id}` : sql``
      const window = limit === undefined ? sql`` : sql`ORDER BY model, asset_id, source_version LIMIT ${limit}`
      return rows(await db.execute(sql`SELECT model, asset_id, source_version, storage, object_key FROM public.media_source_versions ${where} ${window}`))
        .map(row => ({ model: String(row.model), id: String(row.asset_id), storage: String(row.storage), objectKey: String(row.object_key), version: String(row.source_version) }))
    },
    async removeSources(input) {
      await db.execute(sql`DELETE FROM public.media_source_versions WHERE model=${input.model} AND asset_id=${input.id}`)
    },
    async putObject(input) {
      await lockKey(input.storage, input.objectKey)
      const conflict = input.state === 'staged'
        ? sql`ON CONFLICT DO NOTHING`
        : sql`ON CONFLICT (model, id) DO UPDATE SET storage = EXCLUDED.storage, object_key = EXCLUDED.object_key,
          state = EXCLUDED.state, kind = COALESCE(EXCLUDED.kind, media.kind),
          file = CASE WHEN ${input.file !== undefined} THEN EXCLUDED.file ELSE media.file END,
          upload_intent = CASE WHEN ${input.uploadIntent !== undefined} THEN EXCLUDED.upload_intent ELSE media.upload_intent END`
      const written = rows(await db.execute(sql`INSERT INTO public.media (model, id, storage, object_key, state, kind, created_at, file, upload_intent)
        VALUES (${input.model}, ${input.id}, ${input.storage}, ${input.objectKey}, ${input.state}, ${input.kind ?? null}, ${input.createdAt}, ${input.file ? JSON.stringify(input.file) : null}::jsonb,
          ${input.uploadIntent ? JSON.stringify(input.uploadIntent) : null}::jsonb)
        ${conflict} RETURNING id`))
      if (written.length === 0) throw new OperationError('UNIQUE_CONFLICT', 'The media asset identity is already reserved.', { errorReason: 'mediaIdentityReserved' })
    },
    async updateUploadIntent(input: DocumentReference & { readonly intent: MediaUploadIntentRecord }) {
      const updated = rows(await db.execute(sql`UPDATE public.media SET upload_intent = ${JSON.stringify(input.intent)}::jsonb
        WHERE model = ${input.model} AND id = ${input.id} AND state = 'staged' RETURNING id`))
      if (!updated.length) throw new OperationError('UPLOAD_FAILED', 'The upload intent is no longer active.', { errorReason: 'mediaUploadReservationUnavailable' })
    },
    async findObject(input) {
      const row = rows(await db.execute(sql`SELECT * FROM public.media WHERE model = ${input.model} AND id = ${input.id}`))[0]
      return row ? objectRecord(row) : null
    },
    async findObjects(model, ids) {
      if (!ids.length) return []
      const targets = sql.join(ids.map(id => sql`${id}`), sql`, `)
      return rows(await db.execute(sql`SELECT * FROM public.media WHERE model = ${model} AND id IN (${targets})`)).map(objectRecord)
    },
    async lockObject(input, skipLocked = false) {
      const row = rows(await db.execute(sql`SELECT * FROM public.media WHERE model = ${input.model} AND id = ${input.id}
        FOR UPDATE ${skipLocked ? sql`SKIP LOCKED` : sql``}`))[0]
      return row ? objectRecord(row) : null
    },
    async setArchived(input, archived) {
      const updated = await db.execute(sql`UPDATE public.media SET archived=${archived}
        WHERE model=${input.model} AND id=${input.id} AND state='ready' RETURNING id`)
      if (!updated.length) throw new OperationError('OPERATION_NOT_FOUND', 'A ready asset is required.')
    },
    async removeObject(input) {
      await db.execute(sql`DELETE FROM public.media WHERE model = ${input.model} AND id = ${input.id}`)
    },
    async listObjects() {
      return rows(await db.execute(sql`SELECT * FROM public.media ORDER BY model, id`)).map(objectRecord)
    },
    async putRendition(input: MediaRenditionRecord) {
      await lockKey(input.storage, input.objectKey)
      const conflict = input.state === 'staged' ? sql`ON CONFLICT DO NOTHING` : sql`
        ON CONFLICT (model, asset_id, rendition_id) DO UPDATE SET
          storage = EXCLUDED.storage, object_key = EXCLUDED.object_key,
          state = EXCLUDED.state, kind = EXCLUDED.kind, recipe = EXCLUDED.recipe,
          file = EXCLUDED.file, created_at = EXCLUDED.created_at
        WHERE media_renditions.state = 'staged'
          AND media_renditions.storage = EXCLUDED.storage`
      const written = rows(await db.execute(sql`INSERT INTO public.media_renditions
        (model, asset_id, rendition_id, storage, object_key, state, kind, recipe, created_at, file)
        VALUES (${input.model}, ${input.id}, ${input.renditionId}, ${input.storage}, ${input.objectKey}, ${input.state},
          ${input.kind}, ${JSON.stringify(input.recipe)}::jsonb, ${input.createdAt}, ${input.file ? JSON.stringify(input.file) : null}::jsonb)
        ${conflict} RETURNING rendition_id`))
      if (written.length === 0) throw new OperationError('UNIQUE_CONFLICT', 'The rendition identity is already reserved.', { errorReason: 'mediaIdentityReserved' })
    },
    async findRendition(input) {
      const row = rows(await db.execute(sql`SELECT * FROM public.media_renditions
        WHERE model = ${input.model} AND asset_id = ${input.id} AND rendition_id = ${input.renditionId}`))[0]
      return row ? renditionRecord(row) : null
    },
    async lockRendition(input, skipLocked = false) {
      const row = rows(await db.execute(sql`SELECT * FROM public.media_renditions
        WHERE model = ${input.model} AND asset_id = ${input.id} AND rendition_id = ${input.renditionId}
        FOR UPDATE ${skipLocked ? sql`SKIP LOCKED` : sql``}`))[0]
      return row ? renditionRecord(row) : null
    },
    async listRenditions(input) {
      return rows(await db.execute(sql`SELECT * FROM public.media_renditions
        WHERE model = ${input.model} AND asset_id = ${input.id}
        ORDER BY created_at DESC, rendition_id`)).map(renditionRecord)
    },
    async listAllRenditions() {
      return rows(await db.execute(sql`SELECT * FROM public.media_renditions ORDER BY model, asset_id, created_at, rendition_id`)).map(renditionRecord)
    },
    async removeRendition(input) {
      await db.execute(sql`DELETE FROM public.media_renditions
        WHERE model = ${input.model} AND asset_id = ${input.id} AND rendition_id = ${input.renditionId}`)
    },
    async findVisualAssetIds(input) {
      const table = models.get(input.model)?.document
      if (!table || !uploads.has(input.model)) throw new OperationError('INVALID_OPERATION', 'Unknown asset model.')
      const search = metadataSearch(table, input.searchFields, input.search)
      const where = input.where ? sql`AND ${mediaRecordPredicate(input.where, models.get(input.model)!)}` : sql``
      const kind = input.kind ? sql`object.kind = ${input.kind}` : sql`object.kind IN ('image', 'video')`
      const { rows, pagination } = await readWindow(tx => databaseWindow(tx, {
        ...input.window, select: sql`object.id`, from: sql`FROM public.media object
        JOIN ${sql.identifier(table.name)} asset ON asset.id = object.id
        WHERE object.model = ${input.model} AND object.state = 'ready' AND NOT object.archived AND ${kind} ${search} ${where}`,
        order: [
          { expression: sql`asset.created_at`, direction: 'desc', nullable: false },
          { expression: sql`object.id`, direction: 'desc', nullable: false },
        ],
      }))
      return { results: rows.map(row => String(row.id)), pagination }
    },
    async listAssets() {
      const result: DocumentReference[] = []
      for (const model of uploads) {
        for (const row of rows(await db.execute(sql`SELECT id FROM ${sql.identifier(models.get(model)!.document.name)} ORDER BY id`))) {
          result.push({ model, id: String(row.id) })
        }
      }
      return result
    },
  }
  return {
    operations,
    insertRevision: (input: { model: string; documentId: string; id: string; locale?: string; snapshot: unknown }) =>
      writeReferences(models.get(input.model)!, input.documentId, 'revision', input.id, input.locale ?? '', input.snapshot, true),
    async purgeReferences(input: DocumentReference) {
      await db.execute(sql`DELETE FROM public.media_reference WHERE owner_model = ${input.model} AND owner_id = ${input.id}`)
    },
    async removeRevisionReferences(ids: readonly string[]) {
      await db.execute(sql`DELETE FROM public.media_reference WHERE scope = 'revision'
        AND record_id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`)
    },
    async deleteRevisions(input: DocumentReference) {
      await db.execute(sql`DELETE FROM public.media_reference WHERE owner_model = ${input.model} AND owner_id = ${input.id} AND scope = 'revision'`)
    },
  }
}

function mediaRecordPredicate(predicate: DatabasePredicate, model: PostgresModelSchema): SQL {
  if (predicate.kind === 'reference') throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Reference filters require document reads.')
  if ('predicates' in predicate) {
    if (!predicate.predicates.length) throw new OperationError('DATABASE_OPERATION_ERROR', 'Empty record authorization predicate.')
    return sql`(${sql.join(predicate.predicates.map(child => mediaRecordPredicate(child, model)), sql.raw(predicate.kind === 'and' ? ' AND ' : ' OR '))})`
  }
  if (predicate.localized) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized record conditions are unsupported in upload collections.')
  const path = predicate.path.join('.')
  const column = predicate.path.length === 1 && predicate.path[0] === 'id'
    ? 'id'
    : predicate.path.length === 1 && predicate.path[0] === 'createdAt'
      ? 'created_at'
      : predicate.path.length === 1 && predicate.path[0] === 'updatedAt'
        ? 'updated_at'
        : model.document.columns.find(item => item.fieldPath?.join('.') === path)?.name
  if (!column) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization field "${path}".`)
  return filterConditionSql(sql`asset.${sql.identifier(column)}`, predicate.operator, predicate.value)
}

function rows(result: unknown): Row[] { return result as Row[] }

function objectRecord(row: Row): MediaObjectRecord {
  return {
    model: String(row.model), id: String(row.id), storage: String(row.storage), objectKey: String(row.object_key ?? row.id), state: row.state as MediaObjectRecord['state'],
    ...(row.kind ? { kind: row.kind as NonNullable<MediaObjectRecord['kind']> } : {}),
    ...(row.file ? { file: row.file as NonNullable<MediaObjectRecord['file']> } : {}),
    ...(row.archived === true && { archived: true }),
    ...(row.upload_intent ? { uploadIntent: row.upload_intent as MediaUploadIntentRecord } : {}),
    createdAt: new Date(String(row.created_at)).toISOString(),
  }
}

function renditionRecord(row: Row): MediaRenditionRecord {
  return {
    model: String(row.model), id: String(row.asset_id), renditionId: String(row.rendition_id),
    storage: String(row.storage), objectKey: String(row.object_key), state: row.state as MediaRenditionRecord['state'],
    kind: row.kind as MediaRenditionRecord['kind'], recipe: row.recipe as MediaRenditionRecord['recipe'],
    ...(row.file ? { file: row.file as NonNullable<MediaRenditionRecord['file']> } : {}),
    createdAt: new Date(String(row.created_at)).toISOString(),
  }
}
