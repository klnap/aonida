import { MikroORM } from '@mikro-orm/postgresql'
import { createAppServices } from 'aonida/internal'
import { describe, expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('transactional publication events', () => {
  test('publish and unpublish event rows commit with content and roll back with failed publication', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const delivered: string[] = []
      const runtime = await createAppServices({ models: [{ id: 'categories', lifecycle: { drafts: true, revisions: true }, content: { public: true }, localization: 'field', fields: [
        { name: 'name', type: 'text', localized: true, required: true, content: { public: true } }, { name: 'identifier', type: 'text', localized: false, content: { public: true } },
      ] }], database: postgres({ url, maxConnections: 4, outbox: { source: 'https://cms.test/', targets: ['website'], dispatcher: {
        async dispatch({ events, targets }) {
          delivered.push(...events.map(event => event.id))
          return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) }
        },
      } } }) })
      try {
        const draft = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'First', identifier: 'first' } })
        const [empty] = await sql`SELECT count(*)::int AS count FROM aonida_outbox.content_outbox_event`
        expect(empty?.count).toBe(0)
        await expect(runtime.api.transaction(async transaction => {
          await transaction.publish({ model: 'categories', id: draft.id, locale: 'en', expectedVersion: draft.version! })
          throw new Error('rollback publication')
        })).rejects.toThrow('rollback publication')
        expect(await runtime.api.findById({ model: 'categories', id: draft.id, locale: 'en', stage: 'published' })).toBeNull()
        expect((await sql`SELECT count(*)::int AS count FROM aonida_outbox.content_outbox_event`)[0]?.count).toBe(0)

        const lifecycle = (await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [draft.id] }))[0]!
        const published = await runtime.api.publish({ model: 'categories', id: draft.id, locale: 'en', expectedVersion: lifecycle.version })
        const unpublished = await runtime.api.unpublish({ model: 'categories', id: draft.id, locale: 'en', expectedVersion: published.version! })
        expect(unpublished).toBe(true)
        const rows = await sql`SELECT event->>'id' AS id, event->>'source' AS source, event->>'type' AS type, event->'data'->>'change' AS change
          FROM aonida_outbox.content_outbox_event ORDER BY created_at, id`
        expect(rows).toHaveLength(2)
        expect(rows.map(row => row.change)).toEqual(['created', 'removed'])
        expect(rows.every(row => row.source === 'https://cms.test/' && row.type === 'tbd.cms.content.changed.v1')).toBe(true)
        const delivery = await runtime.database!.outbox!.process({ limit: 10 })
        expect(delivery.accepted).toBe(2)
        expect(new Set(delivered).size).toBe(2)
      } finally { await runtime.close() }
    })
  }, 30_000)

  test('an Outbox insert failure rolls back the publication in the same PostgreSQL transaction', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [{ id: 'outbox_categories', lifecycle: { drafts: true, revisions: true }, content: { public: true }, localization: 'field' as const, fields: [
        { name: 'name', type: 'text', localized: true, required: true, content: { public: true } },
      ] }]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 4, outbox: { source: 'https://cms.test/', targets: ['website'], dispatcher: {
        async dispatch({ targets }) { return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' as const })) } },
      } } }) })
      try {
        const draft = await runtime.api.create({ model: 'outbox_categories', locale: 'en', data: { name: 'Failure boundary' } })
        const lifecycle = (await runtime.api.getLifecycleMetadata({ model: 'outbox_categories', ids: [draft.id] }))[0]!
        await sql.unsafe(`CREATE FUNCTION reject_outbox_event_insert() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'injected Outbox persistence failure'; END $$`)
        await sql.unsafe(`CREATE TRIGGER reject_outbox_event_insert BEFORE INSERT ON aonida_outbox.content_outbox_event
          FOR EACH ROW EXECUTE FUNCTION reject_outbox_event_insert()`)

        await expect(runtime.api.publish({ model: 'outbox_categories', id: draft.id, locale: 'en', expectedVersion: lifecycle.version }))
          .rejects.toThrow()
        await expect(runtime.api.findById({ model: 'outbox_categories', id: draft.id, locale: 'en', stage: 'published' })).resolves.toBeNull()
        expect(await sql.unsafe(`SELECT count(*)::int AS count FROM aonida_outbox.content_outbox_event`)).toEqual([{ count: 0 }])
        expect((await runtime.api.getLifecycleMetadata({ model: 'outbox_categories', ids: [draft.id] }))[0]?.version).toBe(lifecycle.version)

        await sql.unsafe('DROP TRIGGER reject_outbox_event_insert ON aonida_outbox.content_outbox_event')
        await sql.unsafe('DROP FUNCTION reject_outbox_event_insert()')
        await expect(runtime.api.publish({ model: 'outbox_categories', id: draft.id, locale: 'en', expectedVersion: lifecycle.version }))
          .resolves.toBeTruthy()
        expect(await sql.unsafe('SELECT count(*)::int AS count FROM aonida_outbox.content_outbox_event')).toEqual([{ count: 1 }])
      } finally { await runtime.close() }
    })
  }, 30_000)
})
