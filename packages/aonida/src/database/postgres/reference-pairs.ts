import type { CompiledField } from 'aonida/database'
import { mediaListStorage, mediaUsageStorage } from '../../../../modules/media/postgres/usage-storage.js'
import { createHash } from 'node:crypto'
import { physicalIdentifier, type PhysicalTable, type PostgresSchema } from './schema.js'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'"
type TableName = (name: string) => string
const marker = 'model-pair:'
export const recordTable = (name: string) => physicalIdentifier(name + '_records')

interface Edge {
  source: PhysicalTable
  pair: string
  target: string
  path: string
  column?: string
  many?: string
  unique?: boolean
  polymorphic?: { model: string; many: boolean; targets: readonly string[] }
  nested?: NonNullable<ReturnType<typeof nestedProjection>>
  media?: ReturnType<typeof mediaUsageStorage>
}

/** Preserve array and block item IDs in the occurrence path. JSON keeps structure only. */
function nestedProjection(table: TableName, root: CompiledField, source: PhysicalTable, column: string, path: string, pairFor: (id: string) => string | undefined) {
  const targets = new Set<string>()
  const visit = (field: CompiledField, keys: string[], occurrence: string, depth: number): string => {
    const at = `val #> ARRAY[${keys.join(',')}]::text[]`
    const poly = field.type === 'polymorphicRelationship'
    const models = poly ? field.targets : field.type === 'relationship' && field.relationTo ? [field.relationTo] : undefined
    if (models?.length) {
      const pairs = models.map(id => {
        const pair = pairFor(id)
        if (!pair) throw new Error('Register a domain target for nested reference ' + field.path)
        targets.add(pair)
        return { id, pair }
      })
      const where = `status=${literal(source.status ?? 'draft')} AND source_id=doc AND field=(${occurrence})`
      const read = field.hasMany ? "COALESCE(jsonb_agg(reference_value ORDER BY position),'[]'::jsonb)" : 'reference_value'
      const items = field.hasMany ? at : 'jsonb_build_array(' + at + ')'
      const rows = `jsonb_array_elements(${items}) WITH ORDINALITY AS refs(item,ord)`
      const select = pairs.map(({ id, pair }) => `SELECT position,
        ${poly ? `jsonb_build_object('model',${literal(id)},'id',target_id)` : 'to_jsonb(target_id)'} AS reference_value
        FROM ${table(pair)} WHERE ${where}`).join(' UNION ALL ')
      return `IF (${at}) IS NOT NULL AND (${at}) <> 'null'::jsonb THEN
        IF storing THEN
          ${poly ? `IF EXISTS (SELECT 1 FROM ${rows} WHERE item->>'model' IS NULL OR item->>'model' NOT IN (${models.map(literal).join(',')}))
            THEN RAISE EXCEPTION 'Invalid nested target'; END IF;` : ''}
          ${pairs.map(({ id, pair }) => `INSERT INTO ${table(pair)} SELECT ${literal(source.status ?? 'draft')},${occurrence},doc,ord-1,
            ${poly ? "item->>'id'" : "item #>> '{}'"} FROM ${rows} ${poly ? "WHERE item->>'model'=" + literal(id) : ''};`).join('\n')}
          replacement := ${field.hasMany ? "'[]'::jsonb" : "'true'::jsonb"};
        ELSE
          SELECT ${read} INTO replacement FROM (${select}) refs;
          IF replacement IS NULL THEN RAISE EXCEPTION 'Missing nested reference'; END IF;
        END IF;
        val := jsonb_set(val,ARRAY[${keys.join(',')}]::text[],replacement);
      END IF;`
    }
    const children = (fields: readonly CompiledField[], keys: string[], parent: string, level: number) =>
      fields.map(child => visit(child, [...keys, literal(child.name)], parent + ' || ' + literal('.' + child.name), level)).filter(Boolean).join('\n')
    if (field.type === 'group') return children(field.fields ?? [], keys, occurrence, depth)
    if (field.type !== 'array' && field.type !== 'blocks') return ''
    const index = 'i' + depth
    const rowKeys = [...keys, index + '::text']
    const row = `(val #> ARRAY[${rowKeys.join(',')}]::text[])`
    const prefix = `${occurrence} || '[' || (${row}->>'id') || ']'`
    const body = field.type === 'blocks' ? (field.blocks ?? []).map(block => {
      const nested = children(block.fields, rowKeys, prefix, depth + 1)
      return nested && `IF ${row}->>'type'=${literal(block.id)} THEN ${nested} END IF;`
    }).join('\n').trim() : children(field.fields ?? [], rowKeys, prefix, depth + 1)
    if (!body) return ''
    const array = keys.length ? at : 'val'
    return `IF (${array}) IS NOT NULL AND (${array}) <> 'null'::jsonb THEN
      FOR ${index} IN 0..jsonb_array_length(${array})-1 LOOP
        IF ${row}->>'id' IS NULL THEN RAISE EXCEPTION 'Missing reference occurrence identity'; END IF;
        ${body}
      END LOOP;
    END IF;`
  }
  const body = visit(root, [], literal(path), 0)
  if (!body) return
  const transform = table(physicalIdentifier(source.name + '_' + column + '_references'))
  const clear = [...targets].map(pair => `DELETE FROM ${table(pair)} WHERE status=${literal(source.status ?? 'draft')}
    AND source_id=doc AND starts_with(field,${literal(path + '[')});`).join('\n')
  return {
    transform, targets: [...targets],
    sql: `CREATE FUNCTION ${transform}(val jsonb, doc text, storing boolean) RETURNS jsonb LANGUAGE plpgsql AS $nested$
      DECLARE replacement jsonb;
      BEGIN IF storing THEN ${clear} END IF;
      ${body}
      RETURN val; END $nested$`,
  }
}

function edges(schema: PostgresSchema, table: TableName, targetTable: TableName, targetsSchema: PostgresSchema, owned: boolean) {
  const result: Edge[] = []
  const names = new Map<string, string>()
  for (const model of schema.models) {
    for (const source of [model.document, model.localized, model.publishedDocument, model.publishedLocalized]) {
      if (!source) continue
      const add = (targetId: string, field: Pick<Edge, 'path' | 'many' | 'column' | 'unique' | 'polymorphic' | 'nested'>) => {
        const target = targetsSchema.models.find(item => item.model.id === targetId)
        if (!target || target.model.upload) return
        const pair = physicalIdentifier(model.document.name + '_' + target.document.name)
        const identity = JSON.stringify([model.model.id, targetId])
        if (names.has(pair) && names.get(pair) !== identity) throw new Error('Ambiguous model pair ' + pair)
        names.set(pair, identity)
        result.push({ source, pair, target: target.document.name, ...field })
      }
      for (const column of source.columns) {
        if (!column.fieldPath) continue
        const path = column.fieldPath.join('.')
        let fields = model.model.fields
        for (const key of column.fieldPath.slice(0, -1)) fields = fields.find(f => f.name === key)?.fields ?? []
        const field = fields.find(f => f.name === column.fieldPath!.at(-1))
        if (field?.type === 'array' || field?.type === 'blocks') {
          const targets = new Set<string>()
          const nested = nestedProjection(table, field, source, column.name, path, id => {
            const target = targetsSchema.models.find(item => item.model.id === id && !item.model.upload)
            if (!target) return
            targets.add(id)
            return physicalIdentifier(model.document.name + '_' + target.document.name)
          })
          if (nested) {
            for (const id of targets) add(id, { path, column: column.name, nested })
            continue
          }
        }
        if (field?.type === 'polymorphicRelationship' && field.targets) {
          const targets = field.targets
          if (targets.every(id => targetsSchema.models.some(item => item.model.id === id && !item.model.upload)))
            for (const id of targets) add(id, { path, column: column.name, polymorphic: { model: id, many: !!field.hasMany, targets } })
          continue
        }
        const many = field?.type === 'array' && field.fields?.length === 1 && field.fields[0]?.name === 'asset' && field.fields[0].type === 'assetUsage' && field.fields[0].required
        const targetId = many ? field.fields![0]!.relationTo : field?.relationTo
        const upload = targetsSchema.models.find(item => item.model.id === targetId && item.model.upload)
        if (upload && (many || field?.type === 'assetUsage' || field?.type === 'relationship')) {
          const media = mediaUsageStorage({
            read: owned ? table(physicalIdentifier(source.name + '_' + column.name + '_media')) : undefined,
            model: literal(model.model.id), field: literal(path), localized: source.kind === 'localized',
            published: source === model.publishedDocument || source === model.publishedLocalized,
            target: literal(upload.model.id), column: quote(column.name), source: table(source.name),
            upload: targetTable(upload.document.name), many: Boolean(many), scalar: field.type === 'relationship',
          })
          result.push({ source, path, column: column.name, pair: 'media_reference', target: upload.document.name, media })
        } else if (column.relationTo) add(column.relationTo, { path, column: column.name, unique: column.unique })
      }
      for (const relation of model.relations) {
        const many = relation.sourceTable === source.name ? relation.name : relation.publishedSourceTable === source.name ? relation.publishedName : undefined
        if (!many) continue
        const upload = targetsSchema.models.find(item => item.model.id === relation.targetModel && item.model.upload)
        if (!upload) add(relation.targetModel, { path: relation.field.path, many })
        else result.push({ source, many, path: relation.field.path, pair: 'media_reference', target: upload.document.name,
          media: mediaListStorage({ read: owned ? table(physicalIdentifier(many + '_media')) : undefined,
            model: literal(model.model.id), field: literal(relation.field.path),
            published: many === relation.publishedName, localized: source.kind === 'localized', target: literal(upload.model.id),
            source: table(source.name), upload: targetTable(upload.document.name), view: table(many),
            insert: table(physicalIdentifier(many + '_insert')) }),
        })
      }
    }
  }
  return result
}

const scope = (edge: Edge) => 'status = ' + literal(edge.source.status ?? 'draft') + ' AND field = ' + literal(edge.path)
const values = (edge: Edge) => literal(edge.source.status ?? 'draft') + ', ' + literal(edge.path)
const signature = (value: unknown) => marker + createHash('sha256').update(JSON.stringify(value)).digest('hex')

function polymorphicRows(edge: Edge, row: string) {
  const value = row + '.' + quote(edge.column!)
  return `jsonb_array_elements(${edge.polymorphic!.many ? value : 'jsonb_build_array(' + value + ')'}) WITH ORDINALITY AS refs(item, ord)`
}

function polymorphicInsert(table: TableName, edge: Edge, row: string, from = '') {
  return `INSERT INTO ${table(edge.pair)} SELECT ${values(edge)}, ${row}.id, ord-1, item->>'id'
    FROM ${from}${polymorphicRows(edge, row)} WHERE item->>'model'=${literal(edge.polymorphic!.model)}`
}

function polymorphicProjection(table: TableName, edges: Edge[]) {
  const rows = edges.map(edge => `SELECT position,jsonb_build_object('model',${literal(edge.polymorphic!.model)},'id',target_id) AS value
    FROM ${table(edge.pair)} WHERE ${scope(edge)} AND source_id=r.id`).join(' UNION ALL ')
  const projection = edges[0]!.polymorphic!.many ? "COALESCE(jsonb_agg(value ORDER BY position),'[]'::jsonb)" : 'value'
  return `(SELECT ${projection} FROM (${rows}) refs)`
}

/** Keep the existing SQL read contracts as views. Only the pair table stores current target IDs. */
export class ReferenceProjectionError extends Error {}

export function planReferencePairs(schema: PostgresSchema, catalog: ReadonlyMap<string, string | null>,
  namespace = 'public', targets: PostgresSchema = schema, namespaces: ReadonlyMap<string, string> = new Map()) {
  const table = (name: string) => quote(namespace) + '.' + quote(name)
  const targetTable = (name: string) => quote(namespaces.get(name) ?? namespace) + '.' + quote(name)
  const statements: string[] = []
  const views = new Map<string, ReadonlySet<string>>()
  const all = edges(schema, table, targetTable, targets, namespace !== 'public')
  const reserved = new Set(schema.models.flatMap(entry => [entry.document.name, entry.localized?.name, entry.publishedDocument?.name,
    entry.publishedLocalized?.name, entry.revisionTable, ...entry.relations.flatMap(link => [link.name, link.publishedName])]))
  const pairs = new Set<string>()
  for (const edge of all) {
    if (edge.media || pairs.has(edge.pair)) continue
    pairs.add(edge.pair)
    const name = table(edge.pair)
    const tag = signature([edge.source.model, edge.target])
    if (reserved.has(edge.pair) || catalog.has(edge.pair) && catalog.get(edge.pair) !== tag)
      throw new Error('Model pair conflicts with existing storage: ' + edge.pair)
    if (catalog.has(edge.pair)) continue
    statements.push(`CREATE TABLE ${name} (status text NOT NULL CHECK (status IN ('draft','published')), field text NOT NULL, source_id text NOT NULL,
      position integer NOT NULL CHECK (position >= 0), target_id text NOT NULL, source_locale text NOT NULL DEFAULT '',
      PRIMARY KEY (status, field, source_id, position), UNIQUE (status, field, source_id, target_id))`,
      `CREATE INDEX ON ${name} (target_id, status, source_id)`, `COMMENT ON TABLE ${name} IS ${literal(tag)}`)
  }
  for (const source of new Set(all.map(edge => edge.source))) {
    const links = all.filter(edge => edge.source === source)
    const singles = links.filter(edge => edge.column)
    const name = table(source.name)
    const base = singles.length ? table(recordTable(source.name)) : name
    // SQL qualification changed during adoption, the logical projection did not.
    const tag = signature([source.columns.map(c => c.name), links.map(({ source: _, ...link }) =>
      link.media ? { ...link, media: JSON.parse(JSON.stringify(link.media).replaceAll('aonida_media.media', 'public.media')) } : link)])
    const installed = catalog.get(singles.length ? source.name : links[0]!.many!)
    if (installed?.startsWith(marker)) {
      if (installed !== tag || links.some(edge => !edge.media && !catalog.has(edge.pair) || edge.many && catalog.get(edge.many) !== tag))
        throw new ReferenceProjectionError('Review changed or incomplete model-pair storage for ' + source.name)
      if (singles.length) views.set(source.name, new Set(singles.filter(edge => !edge.nested).map(edge => edge.column!)))
      for (const edge of links) if (edge.many) views.set(edge.many, new Set())
      continue
    }
    if (singles.length && reserved.has(recordTable(source.name))) throw new Error('Reserved model record table ' + base)
    statements.push(`LOCK TABLE ${name} IN ACCESS EXCLUSIVE MODE`)
    for (const edge of links) {
      if (edge.many) {
        const legacy = table(edge.many)
        statements.push(`LOCK TABLE ${legacy} IN ACCESS EXCLUSIVE MODE`,
          `DO $verify$ BEGIN IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='${legacy}'::regclass
            AND attnum > 0 AND NOT attisdropped AND attname NOT IN ('source_id','target_id','position'))
            OR EXISTS (SELECT 1 FROM ${legacy} link WHERE NOT EXISTS (SELECT 1 FROM ${name} s WHERE s.id=link.source_id))
            THEN RAISE EXCEPTION 'Review legacy columns and source identities in ${legacy}'; END IF; END $verify$`)
      }
      if (edge.nested) {
        if (links.find(item => item.column === edge.column) === edge) {
          statements.push(edge.nested.sql, `UPDATE ${name} SET ${quote(edge.column!)}=${edge.nested.transform}(${quote(edge.column!)},id,true)`)
        }
        statements.push(`DO $verify$ BEGIN IF NOT EXISTS (SELECT 1 FROM ${table(edge.pair)}) THEN RETURN; END IF;
          IF EXISTS (SELECT 1 FROM ${table(edge.pair)} p WHERE status=${literal(source.status ?? 'draft')}
          AND starts_with(field,${literal(edge.path + '[')}) AND NOT EXISTS (SELECT 1 FROM ${targetTable(edge.target)} t WHERE t.id=p.target_id))
          THEN RAISE EXCEPTION 'Unresolved nested reference'; END IF; END $verify$`)
        continue
      }
      if (edge.media) {
        statements.push(...edge.media.migrate)
        if (edge.many) statements.push(`COMMENT ON VIEW ${table(edge.many)} IS ${literal(tag)}`)
        continue
      }
      const pair = table(edge.pair)
      if (edge.polymorphic) {
        const { model, targets } = edge.polymorphic
        statements.push(`DO $verify$ BEGIN IF NOT EXISTS (SELECT 1 FROM ${name}) THEN RETURN; END IF;
          IF EXISTS (SELECT 1 FROM ${name} s, ${polymorphicRows(edge, 's')}
          WHERE s.${quote(edge.column!)} IS NOT NULL AND (item->>'model' IS NULL OR item->>'model' NOT IN (${targets.map(literal).join(',')})
          OR (item->>'model'=${literal(model)} AND NOT EXISTS (SELECT 1 FROM ${targetTable(edge.target)} t WHERE t.id=item->>'id'))))
          THEN RAISE EXCEPTION 'Unresolved polymorphic reference in ${source.name}'; END IF; END $verify$`,
          polymorphicInsert(table, edge, 's', name + ' s, '))
        continue
      }
      const from = edge.many ? table(edge.many) : name
      const target = edge.many ? 'target_id' : quote(edge.column!)
      statements.push(`DO $verify$ BEGIN IF NOT EXISTS (SELECT 1 FROM ${from} WHERE ${target} IS NOT NULL) THEN RETURN; END IF;
        IF EXISTS (SELECT 1 FROM ${from} s WHERE s.${target} IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM ${targetTable(edge.target)} t WHERE t.id=s.${target})) THEN
        RAISE EXCEPTION 'Unresolved reference in ${source.name}.${edge.path.replaceAll("'", "''")}'; END IF; END $verify$`,
        `INSERT INTO ${pair} SELECT ${values(edge)}, ${edge.many ? 'source_id, position' : 'id, 0'}, ${target}${edge.unique && source.kind === 'localized' ? ',locale' : ''} FROM ${from} WHERE ${target} IS NOT NULL`)
      if (edge.unique) statements.push(`CREATE UNIQUE INDEX ON ${pair} (${source.kind === 'localized' ? 'source_locale,' : ''}target_id) WHERE ${scope(edge)}`)
      if (!edge.many) continue
      const view = table(edge.many)
      const insert = table(physicalIdentifier(edge.many + '_insert'))
      statements.push(`DROP TABLE ${view}`, `CREATE VIEW ${view} AS SELECT source_id,target_id,position FROM ${pair} WHERE ${scope(edge)}`,
        `COMMENT ON VIEW ${view} IS ${literal(tag)}`,
        `CREATE FUNCTION ${insert}() RETURNS trigger LANGUAGE plpgsql AS $write$ BEGIN
          INSERT INTO ${pair} VALUES (${values(edge)},NEW.source_id,NEW.position,NEW.target_id); RETURN NEW; END $write$`,
        `CREATE TRIGGER insert_link INSTEAD OF INSERT ON ${view} FOR EACH ROW EXECUTE FUNCTION ${insert}()`)
    }
    if (singles.length) {
      const columns = source.columns.filter(c => !singles.some(link => !link.nested && link.column === c.name)).map(c => quote(c.name))
      const projection = source.columns.map(c => {
        const edge = singles.find(link => link.column === c.name)
        if (edge?.nested) return `${edge.nested.transform}(r.${quote(c.name)},r.id,false) AS ${quote(c.name)}`
        if (edge?.polymorphic) return polymorphicProjection(table, singles.filter(link => link.column === c.name)) + ' AS ' + quote(c.name)
        if (edge?.media) return edge.media.projection + ' AS ' + quote(c.name)
        return edge ? `(SELECT target_id FROM ${table(edge.pair)} WHERE ${scope(edge)} AND source_id=r.id) AS ${quote(c.name)}` : 'r.' + quote(c.name)
      })
      const storedValue = (column: string) => {
        const transform = singles.find(edge => edge.column && quote(edge.column) === column)?.nested?.transform
        return transform ? `${transform}(NEW.${column},NEW.id,true)` : 'NEW.' + column
      }
      const drops = [...new Set(singles.filter(edge => !edge.nested).map(edge => 'DROP COLUMN ' + quote(edge.column!)))]
      const write = table(physicalIdentifier(source.name + '_write'))
      statements.push(`ALTER TABLE ${name} RENAME TO ${quote(recordTable(source.name))}`,
        ...(drops.length ? [`ALTER TABLE ${base} ${drops.join(', ')}`] : []),
        `CREATE VIEW ${name} AS SELECT ${projection.join(', ')} FROM ${base} r`, `COMMENT ON VIEW ${name} IS ${literal(tag)}`,
        `DO $defaults$ DECLARE col record; BEGIN FOR col IN SELECT attname, pg_get_expr(adbin,adrelid) AS expr
          FROM pg_attrdef JOIN pg_attribute ON attrelid=adrelid AND attnum=adnum WHERE adrelid='${base}'::regclass
          LOOP EXECUTE format('ALTER VIEW ${name} ALTER COLUMN %I SET DEFAULT %s',col.attname,col.expr); END LOOP; END $defaults$`,
        `CREATE FUNCTION ${write}() RETURNS trigger LANGUAGE plpgsql AS $write$ BEGIN
          IF TG_OP='INSERT' THEN INSERT INTO ${base} (${columns.join(',')}) VALUES (${columns.map(storedValue).join(',')});
          ELSE UPDATE ${base} SET ${columns.filter(c => c !== '"id"').map(c => c + '=' + storedValue(c)).join(',')}
            WHERE id=OLD.id AND updated_at=OLD.updated_at${columns.includes('"version"') ? ' AND version=OLD.version' : ''};
            IF NOT FOUND THEN RAISE EXCEPTION 'Concurrent document modification' USING ERRCODE='40001'; END IF;
          END IF;
          ${singles.filter(edge => !edge.nested).map(edge => edge.polymorphic
            ? `DELETE FROM ${table(edge.pair)} WHERE ${scope(edge)} AND source_id=NEW.id; ${polymorphicInsert(table, edge, 'NEW')};`
            : edge.media?.write ?? `DELETE FROM ${table(edge.pair)} WHERE ${scope(edge)} AND source_id=NEW.id;
          IF NEW.${quote(edge.column!)} IS NOT NULL THEN INSERT INTO ${table(edge.pair)} VALUES
            (${values(edge)},NEW.id,0,NEW.${quote(edge.column!)}${edge.unique && source.kind === 'localized' ? ',NEW.locale' : ''}); END IF;`).join('\n')}
          RETURN NEW; END $write$`,
        `CREATE TRIGGER write_record INSTEAD OF INSERT OR UPDATE ON ${name} FOR EACH ROW EXECUTE FUNCTION ${write}()`)
    }
    const clean = table(physicalIdentifier(source.name + '_unlink'))
    statements.push(`CREATE FUNCTION ${clean}() RETURNS trigger LANGUAGE plpgsql AS $unlink$ BEGIN
      ${[...new Set(links.filter(edge => !edge.media).map(edge => edge.pair))].map(pair => `DELETE FROM ${table(pair)} WHERE status=${literal(source.status ?? 'draft')} AND source_id=OLD.id;`).join('\n')}
      ${links.map(edge => edge.media?.remove).join('\n')}
      RETURN OLD; END $unlink$`, `CREATE TRIGGER unlink_record AFTER DELETE ON ${base} FOR EACH ROW EXECUTE FUNCTION ${clean}()`)
  }
  return { statements, views }
}
