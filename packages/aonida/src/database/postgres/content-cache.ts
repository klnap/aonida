import { createHash } from 'node:crypto'
import { createOrm, databaseOf, sql } from './orm/index.js'
import type { CompiledSchema } from '../index.js'
import { compilePostgresSchema, physicalIdentifier, type PostgresSchema } from './schema.js'
import { routeOwnedModels } from './registered-owners.js'
import { recordTable } from './reference-pairs.js'

const globals = [
  'aonida_content.content_trash',
  'aonida_localization.cms_content_locales',
  'aonida_localization.cms_model_locale_policies',
  'aonida_localization.cms_project_settings',
]

// An installation is specific to the physical routing, including module owners.
export function cacheLayout(schema: PostgresSchema) {
  return createHash('sha256').update(JSON.stringify(schema.models.map(m => [
    m.model.id, m.document.name, m.localized?.name, m.model.contentPublic,
    m.relations.map(r => [r.name, r.targetModel]), m.model.fields.map(f => [f.name, f.type, f.relationTo]),
  ]))).digest('hex')
}

// Called explicitly by the migration role after model reconciliation, never at startup.
export async function provisionCache(url: string, logical: CompiledSchema) {
  const schema = routeOwnedModels(logical, compilePostgresSchema(logical))
  const orm = await createOrm({ url, maxConnections: 1 })
  try {
    await databaseOf(orm.em).transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
      await tx.execute(sql`SELECT pg_advisory_xact_lock(94071354)`)
      await tx.execute(sql`CREATE SCHEMA IF NOT EXISTS aonida_cache`)
      await tx.execute(sql`CREATE TABLE IF NOT EXISTS aonida_cache.versions (
        model text NOT NULL, slot integer NOT NULL, writer xid8 DEFAULT pg_current_xact_id(), token uuid NOT NULL DEFAULT gen_random_uuid(),
        PRIMARY KEY (model, slot))`)
      await tx.execute(sql`CREATE TABLE IF NOT EXISTS aonida_cache.sources (
        model text NOT NULL, relation regclass PRIMARY KEY, handler oid NOT NULL, layout text NOT NULL)`)
      // Independent writer slots avoid serializing every unrelated edit on one hot row.
      // Compare the entire vector, never a maximum or transaction start order.
      await tx.execute(sql`CREATE OR REPLACE FUNCTION aonida_cache.advance() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          INSERT INTO aonida_cache.versions(model, slot)
          SELECT model, mod(pg_current_xact_id()::text::bigint,32) FROM aonida_cache.sources WHERE relation = TG_RELID
          ON CONFLICT (model,slot) DO UPDATE SET token = gen_random_uuid(), writer = EXCLUDED.writer
          WHERE aonida_cache.versions.writer IS DISTINCT FROM EXCLUDED.writer;
          RETURN NULL;
        END $$`)
      const sources = new Map(globals.map(name => [name, '*']))
      for (const entry of schema.models) {
        if (!entry.model.contentPublic || entry.model.upload) continue
        const id = entry.model.id
        const [owner, table] = entry.document.name.includes('.') ? entry.document.name.split('.') : ['public', entry.document.name]
        const add = async (name: string, target?: string) => {
          const qualified = name.includes('.') ? name : 'public.' + name
          const [row] = await tx.execute(sql`SELECT relkind FROM pg_class WHERE oid=to_regclass(${qualified})`)
          if (row?.relkind === 'r') sources.set(qualified, id)
          else if (row?.relkind === 'v') {
            const physical = target ? physicalIdentifier(table + '_' + target) : recordTable(qualified.split('.')[1]!)
            sources.set(owner + '.' + physical, id)
          } else throw new Error('Apply model migrations before preparing the Content cache.')
        }
        await add(entry.document.name)
        if (entry.localized) await add(entry.localized.name)
        // Current single references and ordered views can share one physical pair.
        for (const field of entry.model.fields) {
          if (field.type !== 'relationship' || !field.relationTo) continue
          const target = schema.models.find(m => m.model.id === field.relationTo)
          if (!target || target.model.upload) continue
          const name = target.document.name.split('.').at(-1)!
          const pair = owner + '.' + physicalIdentifier(table + '_' + name)
          const [row] = await tx.execute(sql`SELECT to_regclass(${pair}) AS name`)
          if (row?.name) sources.set(pair, id)
          for (const rel of entry.relations.filter(r => r.field.path === field.path)) await add(rel.name, name)
        }
      }
      const layout = cacheLayout(schema)
      // A conflicting, application-owned trigger must cause provisioning to fail.
      const previous = await tx.execute(sql`SELECT n.nspname, c.relname FROM aonida_cache.sources s
        JOIN pg_trigger t ON t.oid=s.handler AND t.tgrelid=s.relation
        JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE t.tgname='aonida_cache_version' AND t.tgfoid='aonida_cache.advance()'::regprocedure`)
      for (const row of previous) {
        await tx.execute(sql`DROP TRIGGER aonida_cache_version ON ${sql.identifier(row.nspname, row.relname)}`)
      }
      await tx.execute(sql`DELETE FROM aonida_cache.sources`)
      await tx.execute(sql`DELETE FROM aonida_cache.versions`)
      for (const [name, model] of [...sources].sort()) {
        const table = sql.identifier(...name.split('.'))
        await tx.execute(sql`CREATE TRIGGER aonida_cache_version AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE
          ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION aonida_cache.advance()`)
        await tx.execute(sql`INSERT INTO aonida_cache.sources SELECT ${model},tgrelid,oid,${layout}
          FROM pg_trigger WHERE tgrelid=to_regclass(${name}) AND tgname='aonida_cache_version'`)
        await tx.execute(sql`INSERT INTO aonida_cache.versions(model,slot) VALUES (${model},-1) ON CONFLICT DO NOTHING`)
      }
    })
  } finally { await orm.close() }
}

export function versionReader(schema: PostgresSchema, orm: Awaited<ReturnType<typeof createOrm>>, onQuery?: () => void) {
  let layout: string | undefined
  return async (models: readonly string[]): Promise<string | undefined> => {
    if (orm.em.isInTransaction()) return
    const keys = ['*', ...models]
    layout ??= cacheLayout(schema)
    onQuery?.()
    const [row] = await databaseOf(orm.em).execute(sql`
      SELECT string_agg(token::text, ',' ORDER BY model,slot) AS version
      FROM aonida_cache.versions WHERE model = ANY(${keys}::text[])
      HAVING count(*) FILTER (WHERE slot = -1) = ${keys.length}
        AND (SELECT count(DISTINCT s.model) = ${keys.length}
              AND bool_and(t.oid IS NOT NULL AND t.tgenabled IN ('O','A') AND s.layout = ${layout})
             FROM aonida_cache.sources s LEFT JOIN pg_catalog.pg_trigger t
               ON t.oid = s.handler AND t.tgrelid = s.relation
             WHERE s.model = ANY(${keys}::text[]))`)
    return typeof row?.version === 'string' ? row.version : undefined
  }
}
