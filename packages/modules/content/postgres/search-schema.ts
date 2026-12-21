import { createHash } from 'node:crypto'
import { OperationError } from "aonida/errors"
import { searchFilename } from '../search.js'
import type { CompiledSearchField } from 'aonida/database'
import type { PhysicalTable, PostgresSchema } from 'aonida/database/postgres'

export const searchSchema = 'public'
const identity = (value: string) => '"' + value.replaceAll('"', '""') + '"'
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'"
const qualified = (schema: string, name: string) => `${identity(schema)}.${identity(name)}`
const dbObject = (name: string) => qualified(searchSchema, 'aonida_search_' + name)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const languageConfigurations = new Map([
  ['en', 'english'], ['de', 'german'], ['fr', 'french'], ['es', 'spanish'], ['it', 'italian'], ['pt', 'portuguese'],
])

export function searchLanguages(locales: readonly string[]): readonly string[] {
  return [...new Set(['simple', ...locales.map(locale => languageConfigurations.get(locale.split('-')[0]!.toLowerCase()) ?? 'simple')])]
}

interface SearchSource {
  readonly dependencies?: readonly string[]
  readonly model?: string
  readonly table: string
  readonly columns: readonly string[]
  readonly triggerOnly?: boolean
  readonly handler: string
  readonly id: string
  readonly remove: string
  readonly insert: string
}

export function searchSources(schema: PostgresSchema): readonly SearchSource[] {
  const sources: SearchSource[] = []
  for (const { model, document, localized, revisionTable: revisions } of schema.models) {
    const revisionTable = model.publishing ? revisions : undefined
    if (!model.search && !model.adminSearch) continue
    const paths = new Map([...model.adminSearch?.fields ?? [], ...model.search?.fields ?? []].map(field => [field.path, field]))
    for (const [table, stage] of [[document, 'draft'], [localized, 'draft'], [document, 'published'], [localized, 'published']] as const) {
      if (!table || (!revisionTable && stage === 'published')) continue
      const isLocale = table.kind === 'localized'
      const modelId = literal(model.id)
      const perspective = literal(stage)
      const id = isLocale ? "p_row->>'parent_id'" : "p_row->>'id'"
      const locale = isLocale ? "p_row->>'locale'" : "''"
      const kind = literal(model.upload ? 'media' : model.singleton ? 'singleton' : 'document')
      const filter = `model = ${modelId} AND stage = ${perspective} AND document_id = ${id} AND locale = ${locale}`
      const allowed = [...paths.values()].filter(field => field.localized === isLocale)
      const title = allowed.find(field => field.path === model.adminSearch?.titleField)
      const rowKey = `${modelId}, ${perspective}, ${id}, ${locale}`
      const titleExpression = title ? `NULLIF(left(${rawField(table, title).expression} #>> '{}', 240), '')` : 'NULL'
      const insert = [
        `INSERT INTO ${dbObject('entries')} (model, stage, document_id, locale, field, kind, localized, label)
          VALUES (${rowKey}, '', ${kind}, ${Boolean(localized)}, ${titleExpression})
          ON CONFLICT (model, stage, document_id, locale, field) DO UPDATE SET label = EXCLUDED.label
          WHERE aonida_search_entries.label IS DISTINCT FROM EXCLUDED.label;`,
        ...allowed.map(field => fieldInsert(table, field, rowKey, kind, Boolean(localized), filter)),
      ].join('\n')
      const remove = `DELETE FROM ${dbObject('entries')} WHERE ${filter} AND field NOT IN ('@asset', '@filename');`
      const handler = `sync_${hash(table.name).slice(0, 40)}`
      if (stage === 'published') {
        const index = sources.findIndex(source => source.table === table.name)
        const draft = sources[index]!
        sources[index] = { ...draft, remove: remove + draft.remove,
          insert: `IF p_row->>'published_at' IS NULL THEN ${remove} ELSE ${insert} END IF; ${draft.insert}` }
        continue
      }
      const dependencies = [...new Set(allowed.map(field => table.columns.find(column =>
        column.fieldPath && field.path.split('.').slice(0, column.fieldPath.length).join('.') === column.fieldPath.join('.'))?.name)
        .filter((name): name is string => !!name))]
      const fields = table.columns.flatMap(column => dependencies.includes(column.name) && column.fieldPath
        ? [`${literal(column.name)}, v_snapshot #> ARRAY[${column.fieldPath.map(literal).join(', ')}]::text[]`] : [])
      // jsonb_build_object accepts at most 50 pairs on a standard PostgreSQL build.
      const chunks = Array.from({ length: Math.ceil(fields.length / 50) }, (_, index) =>
        `jsonb_build_object(${fields.slice(index * 50, (index + 1) * 50).join(', ')})`)
      const overlay = revisionTable && fields.length ? `
        SELECT snapshot INTO v_snapshot FROM __owner__.${identity(revisionTable.split('.').at(-1)!)}
        WHERE document_id = ${id} AND status = 'draft' ${isLocale ? `AND locale = ${locale}` : ''}
        ORDER BY version DESC, id DESC LIMIT 1;
        IF FOUND THEN p_row := p_row || ${chunks.join(' || ')}; END IF;` : ''
      sources.push({ table: table.name, model: model.id,
        dependencies: ['id', 'parent_id', 'locale', 'published_at', ...dependencies],
        columns: table.columns.map(column => column.name), handler, id: 'id', remove, insert: overlay + insert })
    }
    if (revisionTable) {
      const refresh = [document, localized].flatMap(table => table ? [
        `PERFORM ${dbObject(`sync_${hash(table.name).slice(0, 40)}`)}(to_jsonb(r), false)
          FROM __owner__.${identity(table.name.split('.').at(-1)!)} r
          WHERE ${table === document ? 'r.id' : 'r.parent_id'} = p_row->>'document_id'
          ${table === document ? '' : "AND r.locale = p_row->>'locale'"};`
      ] : []).join('\n')
      sources.push({ table: revisionTable, model: model.id, triggerOnly: true, dependencies: ['document_id', 'locale', 'status', 'snapshot', 'version', 'id'], columns: ['id', 'document_id', 'status', 'snapshot'], id: 'id',
        handler: `sync_${hash(revisionTable).slice(0, 40)}`, remove: refresh, insert: refresh })
    }
  }
  const media = schema.models.filter(entry => entry.model.upload && (entry.model.search || entry.model.adminSearch))
  if (media.length) {
    const models = media.map(entry => literal(entry.model.id)).join(', ')
    const filenames = media.filter(entry => entry.model.search?.filename || entry.model.adminSearch?.filename).map(entry => literal(entry.model.id)).join(', ') || 'NULL'
    const filter = `model = p_row->>'model' AND stage = 'draft' AND document_id = p_row->>'id' AND locale = ''`
    const remove = `DELETE FROM ${dbObject('entries')} WHERE ${filter} AND field IN ('@asset', '@filename');`
    sources.push({
      table: 'media', dependencies: ['model', 'id', 'state', 'file'], columns: ['model', 'id', 'state', 'file'], handler: 'sync_media_objects', id: 'model, id', remove,
      insert: `IF p_row->>'model' IN (${models}) AND p_row->>'state' = 'ready' AND jsonb_typeof(p_row->'file') = 'object' THEN
        INSERT INTO ${dbObject('entries')} (model, stage, document_id, locale, field, kind)
          VALUES (p_row->>'model', 'draft', p_row->>'id', '', '@asset', 'media')
          ON CONFLICT DO NOTHING;
        IF p_row->>'model' IN (${filenames}) THEN
          IF p_row->'file'->>'filename' IS NULL THEN
            DELETE FROM ${dbObject('entries')} WHERE ${filter} AND field = '@filename';
          ELSE
          INSERT INTO ${dbObject('entries')} (model, stage, document_id, locale, field, kind, weight, primary_match, normalized, label)
          SELECT p_row->>'model', 'draft', p_row->>'id', '', ${literal(searchFilename)}, 'media', 3, true,
            NULLIF(${dbObject('normalize')}(left(filename, 512)), ''), NULLIF(left(filename, 240), '')
          FROM (SELECT p_row->'file'->>'filename' AS filename) f
          ON CONFLICT (model, stage, document_id, locale, field) DO UPDATE SET normalized = EXCLUDED.normalized, label = EXCLUDED.label
          WHERE (aonida_search_entries.normalized, aonida_search_entries.label) IS DISTINCT FROM (EXCLUDED.normalized, EXCLUDED.label);
          END IF;
        END IF;
      ELSE
        ${remove}
      END IF;`,
    })
  }
  return sources
}

function rawField(table: PhysicalTable, field: CompiledSearchField) {
  const physical = table.columns.find(column => column.fieldPath?.length &&
    column.fieldPath.every((part, index) => {
      const step = field.steps[index]
      return step && 'field' in step && step.field === part
    }))
  if (!physical?.fieldPath) throw new OperationError('DATABASE_MIGRATION_ERROR', `Cannot map search field ${table.model}.${field.path} to PostgreSQL storage.`)
  return { expression: `p_row->${literal(physical.name)}`, rest: field.steps.slice(physical.fieldPath.length) }
}

function fieldInsert(table: PhysicalTable, field: CompiledSearchField, rowKey: string, kind: string, localized: boolean, filter: string) {
  const { expression, rest } = rawField(table, field)
  const path = '$' + rest.map(step => 'field' in step ? `.${JSON.stringify(step.field)}` : 'each' in step ? '[*]' : ` ? (@."type" == ${JSON.stringify(step.block)})`).join('')
  const weight = field.weight === 'high' ? 3 : field.weight === 'medium' ? 2 : 1
  const leaf = field.prose ? `${dbObject('prose')}(value)` : `CASE WHEN jsonb_typeof(value) IN ('string', 'number') THEN value #>> '{}' END`
  return `SELECT NULLIF(left(${dbObject('normalize')}(left(string_agg(left(fragment, 32768), ' ' ORDER BY position), 32768)), 32768), '')
    INTO v_text FROM (
      SELECT ${leaf} AS fragment, position FROM jsonb_path_query(${expression}, ${literal(path)}::jsonpath) WITH ORDINALITY AS item(value, position)
      ORDER BY position LIMIT 128
    ) fragments;
    IF v_text IS NULL THEN
      DELETE FROM ${dbObject('entries')} WHERE ${filter} AND field = ${literal(field.path)};
    ELSE
      INSERT INTO ${dbObject('entries')} (model, stage, document_id, locale, field, kind, localized, weight, primary_match, normalized, tokens)
      VALUES (${rowKey}, ${literal(field.path)}, ${kind}, ${localized}, ${weight}, ${field.primary},
        ${field.prose ? 'NULL' : 'v_text'},
        ${field.exact ? 'NULL' : `setweight(to_tsvector(${dbObject('language')}(${localeExpression(table)}), v_text), '${weight === 3 ? 'A' : weight === 2 ? 'B' : 'D'}')`})
      ON CONFLICT (model, stage, document_id, locale, field) DO UPDATE SET normalized = EXCLUDED.normalized, tokens = EXCLUDED.tokens
      WHERE (aonida_search_entries.normalized, aonida_search_entries.tokens) IS DISTINCT FROM (EXCLUDED.normalized, EXCLUDED.tokens);
    END IF;`
}

function localeExpression(table: PhysicalTable) { return table.kind === 'localized' ? "p_row->>'locale'" : "''" }

export function searchFingerprint(schema: PostgresSchema) {
  return hash(JSON.stringify({ version: 2, definitions: schema.models.map(entry => [entry.model.id, entry.model.search, entry.model.adminSearch]), sources: searchSources(schema) }))
}

export function searchInfrastructure(unaccentSchema: string, trigramSchema: string) {
  const unaccent = qualified(unaccentSchema, 'unaccent')
  const trigrams = qualified(trigramSchema, 'gin_trgm_ops')
  return `

    CREATE TABLE IF NOT EXISTS ${dbObject('entries')} (
      model text NOT NULL, stage text NOT NULL CHECK (stage IN ('draft', 'published')), document_id text COLLATE "C" NOT NULL,
      locale text NOT NULL, field text NOT NULL, kind text NOT NULL, localized boolean NOT NULL DEFAULT false,
      weight smallint NOT NULL DEFAULT 0, primary_match boolean NOT NULL DEFAULT false, normalized text COLLATE "C",
      tokens tsvector, label text,
      PRIMARY KEY (model, stage, document_id, locale, field)
    );
    CREATE INDEX IF NOT EXISTS search_exact_identity ON ${dbObject('entries')} (stage, document_id, model, locale) WHERE field = '';
    CREATE INDEX IF NOT EXISTS search_scope ON ${dbObject('entries')} (stage, model, locale);
    CREATE INDEX IF NOT EXISTS search_prefix ON ${dbObject('entries')} (stage, (left(normalized, 256)) text_pattern_ops) WHERE normalized IS NOT NULL;
    CREATE INDEX IF NOT EXISTS search_trigrams ON ${dbObject('entries')} USING gin (normalized ${trigrams}) WHERE normalized IS NOT NULL;
    CREATE INDEX IF NOT EXISTS search_tokens ON ${dbObject('entries')} USING gin (tokens) WHERE tokens IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ${dbObject('state')} (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), fingerprint text NOT NULL, trigram_schema name NOT NULL, source_schema name NOT NULL,
      unaccent_schema name NOT NULL, environment text NOT NULL, ready boolean NOT NULL DEFAULT false
    );
    ALTER TABLE ${dbObject('state')} ADD COLUMN IF NOT EXISTS rebuild_model text;
    CREATE TABLE IF NOT EXISTS ${dbObject('sources')} (
      source text PRIMARY KEY, handler text NOT NULL, cursor jsonb, done boolean NOT NULL DEFAULT false
    );
    CREATE OR REPLACE FUNCTION ${dbObject('environment')}() RETURNS text
      LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
      SELECT CASE WHEN count(*) = 2 AND count(d.oid) = 1 THEN concat_ws('|',
        current_setting('server_version_num'), string_agg(e.extname || ':' || e.extversion || ':' || n.nspname, '|' ORDER BY e.extname),
        max(d.dictinitoption)) END
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
      LEFT JOIN pg_ts_dict d ON (d.dictnamespace, d.dictname) = (n.oid, 'unaccent') AND e.extname = 'unaccent'
      WHERE e.extname IN ('pg_trgm', 'unaccent')
    $fn$;
    CREATE OR REPLACE FUNCTION ${dbObject('normalize')}(value text) RETURNS text
      LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $fn$
      SELECT btrim(regexp_replace(casefold(translate(${unaccent}(${literal(unaccent)}::regdictionary,
        normalize(value, NFKC)), 'Łł', 'Ll') COLLATE pg_catalog.pg_unicode_fast), '[[:space:]]+', ' ', 'g'))
    $fn$;
    CREATE OR REPLACE FUNCTION ${dbObject('language')}(locale text) RETURNS regconfig
      LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $fn$
      SELECT CASE split_part(lower(locale COLLATE "C"), '-', 1)
        ${[...languageConfigurations].map(([locale, config]) => `WHEN ${literal(locale)} THEN ${literal('pg_catalog.' + config)}::regconfig`).join('\n        ')}
        ELSE 'pg_catalog.simple'::regconfig END
    $fn$;
    CREATE OR REPLACE FUNCTION ${dbObject('prose')}(document jsonb) RETURNS text
      LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $fn$
      WITH RECURSIVE nodes(node, positions, depth) AS (
        SELECT document, ARRAY[]::bigint[], 0
        UNION ALL
        SELECT child.node, nodes.positions || child.position, nodes.depth + 1
        FROM nodes CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(nodes.node->'content') = 'array' THEN nodes.node->'content' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS child(node, position)
        WHERE nodes.depth < 64 AND nodes.node->>'type' IN
          ('doc','paragraph','heading','blockquote','bulletList','orderedList','listItem','taskList','taskItem',
           'table','tableRow','tableHeader','tableCell','codeBlock','link','figure','caption','figcaption','details','detailsSummary','detailsContent')
      )
      SELECT string_agg(prose, ' ' ORDER BY parent) FROM (
        SELECT positions[1:depth - 1] AS parent,
          string_agg(CASE WHEN node->>'type' = 'text' THEN left(node->>'text', 4096) ELSE ' ' END, '' ORDER BY positions) AS prose
        FROM (
          SELECT * FROM nodes WHERE (node->>'type' = 'text' AND jsonb_typeof(node->'text') = 'string') OR node->>'type' = 'hardBreak'
          ORDER BY positions LIMIT 8192
        ) fragments GROUP BY positions[1:depth - 1]
      ) blocks
    $fn$;
    ${changeTrigger(dbObject('on_change'))}
  `
}

// A trigger must depend only on a function in its own owner namespace.
function changeTrigger(name: string) {
  return `
    CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
          IF TG_NARGS > 1 AND NOT EXISTS (
            SELECT FROM jsonb_array_elements_text(TG_ARGV[1]::jsonb) AS dep(key)
            WHERE to_jsonb(NEW)->dep.key IS DISTINCT FROM to_jsonb(OLD)->dep.key
          ) THEN RETURN NEW; END IF;
          IF (OLD.id, to_jsonb(OLD)->>'document_id', to_jsonb(OLD)->>'locale', to_jsonb(OLD)->>'parent_id', to_jsonb(OLD)->>'model')
            IS DISTINCT FROM (NEW.id, to_jsonb(NEW)->>'document_id', to_jsonb(NEW)->>'locale', to_jsonb(NEW)->>'parent_id', to_jsonb(NEW)->>'model') THEN
            EXECUTE format('SELECT %I.%I($1, true)', 'public', 'aonida_search_' || TG_ARGV[0]) USING to_jsonb(OLD);
          END IF;
        ELSIF TG_OP = 'DELETE' THEN
          EXECUTE format('SELECT %I.%I($1, true)', 'public', 'aonida_search_' || TG_ARGV[0]) USING to_jsonb(OLD);
        END IF;
        IF TG_OP <> 'DELETE' THEN
          EXECUTE format('SELECT %I.%I($1, false)', 'public', 'aonida_search_' || TG_ARGV[0]) USING to_jsonb(NEW);
          RETURN NEW;
        END IF;
        RETURN OLD;
      END;
    $fn$;
  `
}

export function installSource(source: SearchSource, ownerSchema: string, localTrigger = false): string {
  const trigger = localTrigger ? qualified(ownerSchema, 'tbd_search_on_change') : dbObject('on_change')
  const handler = dbObject(source.handler)
  const table = qualified(ownerSchema, source.table)
  const body = `DECLARE v_text text; v_snapshot jsonb; BEGIN
    IF p_delete THEN ${source.remove} ELSE ${source.insert} END IF;
  END;`
  return `
    CREATE OR REPLACE FUNCTION ${handler}(p_row jsonb, p_delete boolean) RETURNS void
      LANGUAGE plpgsql SET search_path = pg_catalog AS ${literal(body.replaceAll('__owner__', identity(ownerSchema)))};
    ${localTrigger ? changeTrigger(trigger) : ''}
    DROP TRIGGER IF EXISTS tbd_search_sync ON ${table};
    CREATE TRIGGER tbd_search_sync AFTER INSERT OR UPDATE OR DELETE ON ${table}
      FOR EACH ROW EXECUTE FUNCTION ${trigger}(${literal(source.handler)}${source.dependencies ? `, ${literal(JSON.stringify(source.dependencies))}` : ''});
  `
}

export { dbObject, identity, qualified }
