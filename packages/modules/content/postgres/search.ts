import { databaseWindow } from 'aonida/database/postgres/pagination'
import { pageMetadata } from 'aonida/models/pagination'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { OperationError } from "aonida/errors"
import { isDocumentId } from 'aonida/models/identity'
import { searchFilename } from '../search.js'
import type { SearchDatabase } from 'aonida/database'
import type { PostgresSchema } from 'aonida/database/postgres'
import { searchFingerprint, searchLanguages } from './search-schema.js'

type Transaction = <T>(run: (db: Executor) => Promise<T>) => Promise<T>

const unavailable = () => new OperationError('SEARCH_UNAVAILABLE',
  'Content search is unavailable. Provision pg_trgm and unaccent, prepare the projection, and finish backfill for the active schema.')

export interface PublicSearchMatchesInput {
  readonly delivery?: readonly string[]
  readonly model: string
  readonly fields: readonly string[]
  readonly locale?: string
  readonly query: string
  readonly stage: 'draft' | 'published'
  readonly candidates: SQL
}

export interface AdministrativeSearchMatchesInput {
  readonly model: string
  readonly fields: readonly string[]
  readonly locale?: string
  readonly allLocales?: boolean
  readonly locales?: readonly string[]
  readonly query: string
  readonly stage: 'draft' | 'published'
  readonly candidates: SQL
  readonly matchIdentity: boolean
}

/** Returns a bounded-query-compatible relation with one row per matching logical ID. */
export async function postgresPublicSearchMatches(db: Executor, schema: PostgresSchema, input: PublicSearchMatchesInput): Promise<SQL> {
  return collectionMatches(db, schema, input)
}

// Compiled schemas are immutable. Reuse the generated projection definition across reads.
const fingerprints = new WeakMap<object, string>()
function fingerprintFor(owner: object, schema: PostgresSchema) {
  let fingerprint = fingerprints.get(owner)
  if (!fingerprint) {
    fingerprint = searchFingerprint(schema)
    fingerprints.set(owner, fingerprint)
  }
  return fingerprint
}

export function postgresAdministrativeMatches(db: Executor, models: ReadonlyMap<string, PostgresSchema['models'][number]>, input: AdministrativeSearchMatchesInput) {
  return collectionMatches(db, { models: [...models.values()] }, input, input, models)
}

async function collectionMatches(db: Executor, schema: PostgresSchema, input: PublicSearchMatchesInput, admin?: AdministrativeSearchMatchesInput, owner: object = schema): Promise<SQL> {
  const entry = schema.models.find(candidate => candidate.model.id === input.model)
  const search = admin ? entry?.model.adminSearch : entry?.model.search
  if (!entry || !search) throw new OperationError('SEARCH_UNAVAILABLE', 'Search is not configured for this collection.')
  if (typeof input.query !== 'string' || input.query.length > 120 || input.query.includes('\0') ||
      (input.query.match(/[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0) > 16) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'Enter at most 120 characters and 16 search terms.')
  }
  if (!admin && ((entry.model.publishing && input.stage !== 'published') || (!entry.model.publishing && input.stage !== 'draft'))) {
    throw new OperationError('QUERY_VALIDATION_ERROR', 'The requested search representation is not public for this collection.')
  }

  let state: { ready: boolean; fingerprint: string; trigram_schema: string; query: string; extensions_ready: boolean } | undefined
  try {
    const rows = await db.execute(sql`
      SELECT ready, fingerprint, trigram_schema::text,
        set_config('pg_trgm.word_similarity_threshold', '0.42', true), public.aonida_search_normalize(${input.query}) AS query,
        environment = public.aonida_search_environment() AS extensions_ready
      FROM public.aonida_search_state WHERE source_schema = current_schema()
    `) as readonly typeof state[]
    state = rows[0]
  } catch (error) {
    const cause = error instanceof Error ? error.cause ?? error : error
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
    if (code === '57014') throw new OperationError('SEARCH_TIMEOUT', 'Search timed out. Narrow the search and try again.')
    if (code === '42P01' || code === '3F000' || code === '42883' || code === '42704' || code === '42501') throw unavailable()
    throw error
  }
  if (!state || state.fingerprint !== fingerprintFor(owner, schema) || !state.extensions_ready) throw unavailable()
  if (!state.ready) throw new OperationError('SEARCH_INDEX_INCOMPLETE', 'Finish the search backfill before using content search.')

  const normalized = state.query
  if ([...normalized].length > 256) throw new OperationError('QUERY_VALIDATION_ERROR', 'The normalized search term is too long.')
  if (!/[\p{L}\p{N}]/u.test(normalized)) return sql`SELECT NULL::text AS document_id, NULL::double precision AS score WHERE false`
  const fields = search.fields.map(field => field.path).filter(path => input.fields.includes(path))
  if (search.filename && input.fields.includes(searchFilename)) fields.push(searchFilename)
  if (!fields.length && !admin?.matchIdentity) return sql`SELECT NULL::text AS document_id, NULL::double precision AS score WHERE false`

  const locale = input.locale ?? ''
  const routed = input.delivery && input.delivery.length > 1
  const locales = admin?.allLocales ? admin.locales ?? [] : routed ? input.delivery! : locale ? [locale] : []
  const candidate = sql`EXISTS (SELECT 1 FROM ${input.candidates} candidate WHERE candidate.logical_id = e.document_id COLLATE "default"
    ${routed ? sql`AND (e.locale = '' OR e.locale = candidate.delivery_locale)` : sql``})`
  const selected = routed ? sql`(SELECT delivery_locale FROM ${input.candidates} candidate WHERE candidate.logical_id = e.document_id COLLATE "default")` : sql`${locale}`
  const eligible = sql`FROM public.aonida_search_entries e
    WHERE e.model = ${input.model} AND e.stage = ${input.stage}
      AND ${candidate}
      AND e.weight > 0 AND e.field = ANY(ARRAY[${sql.join(fields.map(field => sql`${field}`), sql`, `)}]::text[])
      AND (e.locale = '' OR e.locale = ANY(ARRAY[${sql.join(locales.map(code => sql`${code}`), sql`, `)}]::text[]))
      AND NOT EXISTS (SELECT 1 FROM public.content_trash trash WHERE trash.model = e.model AND trash.document_id = e.document_id)
      AND EXISTS (
        SELECT 1 FROM public.aonida_search_entries root
        WHERE (root.model, root.stage, root.document_id, root.locale, root.field) =
          (e.model, e.stage, e.document_id, '', '')
          AND (NOT root.localized OR ${!!admin?.allLocales} OR EXISTS (
            SELECT 1 FROM public.aonida_search_entries translation
            WHERE (translation.model, translation.stage, translation.document_id, translation.locale, translation.field) =
              (e.model, e.stage, e.document_id, ${selected}, '')
          ))
      )
      AND (e.kind <> 'media' OR EXISTS (
        SELECT 1 FROM public.aonida_search_entries asset
        WHERE (asset.model, asset.stage, asset.document_id, asset.locale, asset.field) =
          (e.model, e.stage, e.document_id, '', '@asset')
      ))`
  const branches: SQL[] = []
  if ((!admin || admin.matchIdentity) && isDocumentId(input.query)) {
    branches.push(sql`SELECT e.document_id, 1::integer AS tier, 1::real AS relevance
      FROM public.aonida_search_entries e WHERE e.model = ${input.model} AND e.stage = ${input.stage}
        AND e.field = '' AND e.document_id = ${input.query}
        AND ${candidate}
        AND NOT EXISTS (SELECT 1 FROM public.content_trash trash
          WHERE trash.model = e.model AND trash.document_id = e.document_id)
        AND (NOT e.localized OR ${!!admin?.allLocales} OR EXISTS (
          SELECT 1 FROM public.aonida_search_entries translation
          WHERE (translation.model, translation.stage, translation.document_id, translation.locale, translation.field) =
            (e.model, e.stage, e.document_id, ${selected}, '')
        ))
        AND (e.kind <> 'media' OR EXISTS (
          SELECT 1 FROM public.aonida_search_entries asset
          WHERE (asset.model, asset.stage, asset.document_id, asset.locale, asset.field) =
            (e.model, e.stage, e.document_id, '', '@asset')
        ))`)
  }
  const matches = textMatches(normalized, sql`e.document_id`, eligible, locales, state.trigram_schema, branches, Boolean(admin))
  return sql`SELECT document_id,
    ((9 - tier)::double precision + LEAST(GREATEST(relevance::double precision, 0), 0.999999)) AS score
    FROM (SELECT DISTINCT ON (document_id) document_id, tier, relevance
      FROM (${matches}) matches
      ORDER BY document_id, tier, relevance DESC) best`
}

export function postgresSearch(schema: PostgresSchema, transaction: Transaction): SearchDatabase {
  const fingerprint = searchFingerprint(schema)
  const titles = Object.fromEntries(schema.models.flatMap(({ model }) => model.adminSearch?.titleField ? [[model.id, model.adminSearch.titleField]] : []))
  return async input => {
    input.signal?.throwIfAborted()
    try {
      return await transaction(async db => {
        input.signal?.throwIfAborted()
        await db.execute(sql`SET LOCAL statement_timeout = '900ms'`)
        await db.execute(sql`SET LOCAL plan_cache_mode = force_custom_plan`)
        await db.execute(sql`SET LOCAL pg_trgm.word_similarity_threshold = '0.42'`)
        const [state] = await db.execute(sql`
          SELECT ready, fingerprint, trigram_schema::text, public.aonida_search_normalize(${input.query}) AS query,
            environment = public.aonida_search_environment() AS extensions_ready
          FROM public.aonida_search_state WHERE source_schema = current_schema()
        `) as readonly { ready: boolean; fingerprint: string; trigram_schema: string; query: string; extensions_ready: boolean }[]
        if (!state || state.fingerprint !== fingerprint || !state.extensions_ready) throw unavailable()
        if (!state.ready) throw new OperationError('SEARCH_INDEX_INCOMPLETE', 'Finish the search backfill before using content search.')
        input.signal?.throwIfAborted()
        const normalized = state.query
        const hasText = /[\p{L}\p{N}]/u.test(normalized)
        const technicalId = input.exactId
        if ([...normalized].length > 256) throw new OperationError('QUERY_VALIDATION_ERROR', 'The normalized search term is too long.')
        if (!hasText && !technicalId) return { results: [], pagination: pageMetadata(input.window.plan, 0, { total: 0, prev: false, next: false }) }
        const eligible = sql`FROM public.aonida_search_entries e JOIN grants g USING (model)
          WHERE e.stage = ${input.stage}
            AND (g.ids = '"all"'::jsonb OR g.ids ? e.document_id)
            AND (e.locale = '' OR g.locales ? e.locale)
            AND NOT EXISTS (SELECT 1 FROM public.content_trash trash WHERE trash.model = e.model AND trash.document_id = e.document_id)
            AND EXISTS (
              SELECT 1 FROM public.aonida_search_entries root WHERE (root.model, root.stage, root.document_id, root.locale, root.field) =
                (e.model, e.stage, e.document_id, '', '')
              AND (NOT root.localized OR e.locale <> '' OR (${input.allLocales} AND e.stage = 'draft') OR EXISTS (
                SELECT 1 FROM jsonb_array_elements_text(g.locales) AS requested(locale)
                JOIN public.aonida_search_entries translation ON
                  (translation.model, translation.stage, translation.document_id, translation.locale, translation.field) =
                  (e.model, e.stage, e.document_id, requested.locale, '')
              ))
            )
            AND (e.kind <> 'media' OR EXISTS (
              SELECT 1 FROM public.aonida_search_entries asset WHERE (asset.model, asset.stage, asset.document_id, asset.locale, asset.field) =
                (e.model, e.stage, e.document_id, '', '@asset')
            ))`
        const fields = sql`${eligible} AND e.weight > 0 AND g.fields ? e.field`
        const branches: SQL[] = []
        if (technicalId) branches.push(sql`
          SELECT e.*, 1 AS tier, 1::real AS relevance ${eligible}
          AND e.field = '' AND g.match_identity AND e.document_id = ${technicalId}`)
        const matches = textMatches(normalized, sql`e.*`, fields, input.locales, state.trigram_schema, branches)
        const prefix = sql`
          WITH grants AS MATERIALIZED (
            SELECT v->>'model' AS model, v->'fields' AS fields, v->'ids' AS ids, (v->>'matchIdentity')::boolean AS match_identity,
              (${JSON.stringify(titles)}::jsonb)->>(v->>'model') AS title_field,
              (${JSON.stringify(input.modelLocales)}::jsonb)->(v->>'model') AS locales
            FROM jsonb_array_elements(${JSON.stringify(input.grants)}::jsonb) v
          ), matches AS (
            ${matches}
          ), visible AS (
            SELECT m.model, m.document_id, m.kind, m.tier, m.relevance, m.locale AS match_locale,
              COALESCE(selected.locale, '') AS locale,
              COALESCE(array_position(ARRAY(SELECT jsonb_array_elements_text(g.locales)), selected.locale), 2147483647) AS locale_position,
              CASE WHEN g.fields ? g.title_field THEN COALESCE(selected.label, root.label) END AS title,
              CASE WHEN g.fields ? ${searchFilename} THEN filename.label END AS filename
            FROM matches m
            JOIN grants g USING (model)
            JOIN public.aonida_search_entries root ON (root.model, root.stage, root.document_id, root.locale, root.field) =
              (m.model, m.stage, m.document_id, '', '')
            LEFT JOIN LATERAL (
              SELECT l.locale, l.label FROM jsonb_array_elements_text(g.locales) WITH ORDINALITY AS preferred(code, position)
              JOIN public.aonida_search_entries l ON (l.model, l.stage, l.document_id, l.locale, l.field) =
                (m.model, m.stage, m.document_id, preferred.code, '')
              WHERE root.localized AND (m.locale = '' OR m.locale = l.locale)
              ORDER BY preferred.position LIMIT 1
            ) selected ON true
            LEFT JOIN public.aonida_search_entries filename ON m.kind = 'media' AND
              (filename.model, filename.stage, filename.document_id, filename.locale, filename.field) =
                (m.model, m.stage, m.document_id, '', ${searchFilename})
          ), best AS (
            SELECT DISTINCT ON (model, document_id) model, document_id, kind, tier, relevance, locale,
              COALESCE(CASE WHEN btrim(title) <> '' THEN title END,
                CASE WHEN btrim(filename) <> '' THEN filename END, document_id) AS title
            FROM visible
            ORDER BY model, document_id, tier, relevance DESC, (match_locale <> '') DESC, locale_position, locale COLLATE "C"
          )
        `
        const { rows, pagination } = await databaseWindow(db, {
          ...input.window, binding: [fingerprint, input.window.binding], prefix,
          select: sql`*`, from: sql`FROM best WHERE true`,
          count: sql`SELECT count(*) AS total_docs FROM (SELECT DISTINCT model, document_id FROM matches) ids`,
          order: [{ expression: sql`tier`, direction: 'asc' }, { expression: sql`relevance`, direction: 'desc' },
            { expression: sql`model COLLATE "C"`, direction: 'asc' }, { expression: sql`document_id COLLATE "C"`, direction: 'asc' }],
        })
        input.signal?.throwIfAborted()
        return { pagination, results: rows.map(row => ({
          model: String(row.model), id: String(row.document_id), kind: row.kind as 'document' | 'singleton' | 'media', tier: Number(row.tier), relevance: Number(row.relevance),
          title: String(row.title), ...(row.locale ? { locale: String(row.locale) } : {}),
        })) }
      })
    } catch (error) {
      input.signal?.throwIfAborted()
      const cause = error instanceof Error ? error.cause ?? error : error
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
      if (code === '57014') throw new OperationError('SEARCH_TIMEOUT', 'Search timed out. Narrow the search and try again.')
      if (code === '42P01' || code === '3F000' || code === '42883' || code === '42704' || code === '42501') throw unavailable()
      if (error instanceof OperationError) throw error
      throw new OperationError('DATABASE_OPERATION_ERROR', 'Content search failed.', { cause: error })
    }
  }
}

// Widen only an empty authorized result set. The one-time filter is independent of page size.
function textMatches(raw: string, columns: SQL, fields: SQL, locales: readonly string[], trigramSchema: string, branches: SQL[], collection = false): SQL {
  const quoted = /^".+"$/u.test(raw)
  const term = quoted ? raw.slice(1, -1).trim() : raw
  const escaped = term.replace(/[!%_]/g, character => '!' + character)
  const text = sql`${fields} AND (e.tokens IS NOT NULL OR e.field = '@filename')`
  branches.push(sql`SELECT ${columns}, CASE WHEN e.tokens IS NULL AND e.field <> '@filename' THEN 1
      WHEN e.primary_match THEN 2 ELSE 3 END AS tier, (e.weight / 4.0 + 0.2)::real AS relevance
    ${fields} AND e.normalized IS NOT NULL AND left(e.normalized, 256) = ${term} AND e.normalized = ${term}`)
  if (!quoted) branches.push(sql`SELECT ${columns}, 4 AS tier,
    (e.weight / 4.0 + CASE WHEN e.primary_match THEN 0.1 ELSE 0 END)::real AS relevance
    ${text} AND e.normalized IS NOT NULL AND left(e.normalized, 256) LIKE ${escaped + '%'} ESCAPE '!'`)
  if (quoted || /[\p{L}\p{N}]{3}/u.test(term)) {
    for (const language of searchLanguages(locales)) {
      const config = sql`${'pg_catalog.' + language}::regconfig`
      const queries = [
        ...(!quoted ? [{ tier: 5, query: sql`plainto_tsquery(${config}, ${term})` }] : []),
        ...(quoted || term.includes(' ') ? [{ tier: 3, query: sql`phraseto_tsquery(${config}, ${term})` }] : []),
      ]
      for (const { tier, query } of queries) branches.push(sql`SELECT ${columns}, ${sql.raw(String(tier))} AS tier,
        ts_rank_cd(e.tokens, ${query}, 33) AS relevance
        ${fields} AND public.aonida_search_language(e.locale) = ${config} AND e.tokens IS NOT NULL AND e.tokens @@ ${query}`)
    }
    if (!quoted) branches.push(sql`SELECT ${columns}, 6 AS tier, (e.weight / 4.0)::real AS relevance
      ${text} AND e.normalized IS NOT NULL AND e.normalized LIKE ${'%' + escaped + '%'} ESCAPE '!'`)
  }
  // Preserve the Dashboard's short title lookup without expanding every field or invoking trigrams.
  if (collection && !quoted && [...term].length === 2) branches.push(sql`
    SELECT ${columns}, 6 AS tier, (e.weight / 4.0)::real AS relevance
    ${text} AND e.primary_match AND strpos(e.normalized, ${term}) > 0`)
  const strong = sql.join(branches, sql` UNION ALL `)
  if (quoted || !/^[\p{L}]{4,64}$/u.test(term)) return strong
  const trigram = sql.identifier(trigramSchema)
  return sql`WITH strong AS MATERIALIZED (${strong})
    SELECT * FROM strong UNION ALL SELECT ${columns}, 7 AS tier,
      (${trigram}.word_similarity(${term}, e.normalized) * (0.7 + e.weight * 0.1))::real AS relevance
    ${text} AND NOT EXISTS (SELECT FROM strong)
      AND e.weight >= 2 AND e.normalized IS NOT NULL AND char_length(e.normalized) <= 256
      AND e.normalized OPERATOR(${trigram}.%>) ${term}`
}
