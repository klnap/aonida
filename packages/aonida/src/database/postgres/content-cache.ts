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
        model text NOT NULL, slot integer NOT NULL, writer xid8 DEFAULT pg_current_xact_id(), token bigint NOT NULL DEFAULT 1,
        PRIMARY KEY (model, slot))`)
      await tx.execute(sql`CREATE TABLE IF NOT EXISTS aonida_cache.sources (
        model text NOT NULL, relation regclass PRIMARY KEY, handler oid NOT NULL, layout text NOT NULL)`)
      await tx.execute(sql`CREATE TABLE IF NOT EXISTS aonida_cache.history (
        singleton boolean PRIMARY KEY CHECK (singleton), epoch uuid NOT NULL DEFAULT gen_random_uuid())`)
      // Reconciliation resets disposable counters. Always retire the old namespace atomically.
      await tx.execute(sql`INSERT INTO aonida_cache.history(singleton) VALUES (true)
        ON CONFLICT (singleton) DO UPDATE SET epoch = gen_random_uuid()`)
      await tx.execute(sql`CREATE OR REPLACE FUNCTION aonida_cache.advance() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        DECLARE
          resource text;
          xid xid8 := pg_current_xact_id();
          stripe integer := mod(xid::text::bigint,32);
        BEGIN
          SELECT model INTO STRICT resource FROM aonida_cache.sources WHERE relation = TG_RELID;
          IF EXISTS (SELECT FROM aonida_cache.versions WHERE model = resource AND writer = xid) THEN
            RETURN NULL;
          END IF;
          -- Never queue behind a different writer while holding another resource.
          -- A collision can spill past the initial stripes. Reservations end with the transaction.
          WHILE NOT pg_try_advisory_xact_lock(94071354, stripe) LOOP
            stripe := stripe + 1;
          END LOOP;
          INSERT INTO aonida_cache.versions(model, slot) VALUES (resource, stripe)
          ON CONFLICT (model,slot) DO UPDATE SET token = aonida_cache.versions.token + 1, writer = EXCLUDED.writer;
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
      // Upgrade the pre-release UUID table only after discarding its old contents.
      await tx.execute(sql`DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='aonida_cache.versions'::regclass
                   AND attname='token' AND atttypid='uuid'::regtype) THEN
          ALTER TABLE aonida_cache.versions ALTER COLUMN token DROP DEFAULT,
            ALTER COLUMN token TYPE bigint USING 1::bigint, ALTER COLUMN token SET DEFAULT 1;
        END IF;
      END $$`)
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
      SELECT (SELECT epoch::text FROM aonida_cache.history WHERE singleton) || ':' ||
             string_agg(total::text, ',' ORDER BY model COLLATE "C") AS version
      FROM (SELECT model, sum(token) AS total FROM aonida_cache.versions
            WHERE model = ANY(${keys}::text[]) GROUP BY model HAVING bool_or(slot = -1)) evidence
      HAVING NOT pg_catalog.pg_is_in_recovery() AND count(*) = ${keys.length}
        AND (SELECT count(DISTINCT s.model) = ${keys.length}
              AND bool_and(t.oid IS NOT NULL AND t.tgtype = 60 AND t.tgfoid = 'aonida_cache.advance()'::regprocedure AND t.tgenabled IN ('O','A') AND s.layout = ${layout})
             FROM aonida_cache.sources s LEFT JOIN pg_catalog.pg_trigger t
               ON t.oid = s.handler AND t.tgrelid = s.relation
             WHERE s.model = ANY(${keys}::text[]))`)
    return typeof row?.version === 'string' ? row.version : undefined
  }
}
