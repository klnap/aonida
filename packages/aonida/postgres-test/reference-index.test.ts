import fc from 'fast-check'
import { MikroORM } from '@mikro-orm/postgresql'
import { describe, expect, test } from 'vite-plus/test'
import { createAppServices } from '../src/application/app-services.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const models = [
  { id: 'index_targets', localization: 'none' as const, fields: [{ name: 'title', type: 'text' as const }] },
  { id: 'index_sources', localization: 'none' as const, fields: [
    { name: 'title', type: 'text' as const },
    { name: 'strong', type: 'relationship' as const, relationTo: 'index_targets', localized: false },
    { name: 'weak', type: 'relationship' as const, relationTo: 'index_targets', weak: true, localized: false },
    { name: 'many', type: 'relationship' as const, relationTo: 'index_targets', hasMany: true, localized: false },
  ] },
]

describe('transactional content reference index', () => {
  test('reindexing and reference changes are atomic and protect live legacy references without rewriting their metadata', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const first = await runtime.api.create({ model: 'index_targets', data: { title: 'First' } })
        const second = await runtime.api.create({ model: 'index_targets', data: { title: 'Second' } })
        const optional = await runtime.api.create({ model: 'index_targets', data: { title: 'Optional' } })
        const source = await runtime.api.create({ model: 'index_sources', data: { title: 'Source', strong: first.id, weak: optional.id } })

        const identities = () => sql`SELECT target_id, xmin::text AS written FROM aonida_content.content_reference_index
          WHERE source_model='index_sources' AND source_id=${source.id} ORDER BY target_id`
        const initial = await identities()
        expect(initial).toHaveLength(2)
        await runtime.api.update({ atomic: true, model: 'index_sources', id: source.id, data: { title: 'Edited' } })
        expect(await identities()).toEqual(initial)

        const diagnostics = () => runtime.diagnostics()
        expect((await diagnostics()).checks.find(item => item.capability === 'references')).toMatchObject({ status: 'degraded' })

        const rebuilt = await runtime.api.reindexReferences({ model: 'index_sources', context: { actor: { type: 'system', id: 'test' } } })
        expect(rebuilt).toEqual({ model: 'index_sources', documents: 1, references: 2 })
        expect((await diagnostics()).checks.find(item => item.capability === 'references')).toMatchObject({ status: 'healthy' })
        const indexBefore = await sql.unsafe('SELECT target_id,weak FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2 ORDER BY target_id', ['index_sources', source.id])
        expect(indexBefore).toEqual([{ target_id: first.id, weak: false }, { target_id: optional.id, weak: true }])

        await runtime.api.update({ atomic: true, model: 'index_sources', id: source.id, data: { strong: second.id } })
        await expect(runtime.api.transaction(async transaction => {
          await transaction.update({ atomic: true, model: 'index_sources', id: source.id, data: { strong: first.id } })
          throw new Error('rollback the enclosing transaction')
        })).rejects.toThrow('rollback the enclosing transaction')

        const afterRollback = await sql.unsafe('SELECT target_id,weak FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2 ORDER BY target_id', ['index_sources', source.id])
        expect(afterRollback).toEqual([{ target_id: second.id, weak: false }, { target_id: optional.id, weak: true }])
        await expect(runtime.api.delete({ atomic: true, model: 'index_targets', id: first.id })).resolves.toBe(true)
        await expect(runtime.api.delete({ atomic: true, model: 'index_targets', id: second.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.delete({ atomic: true, model: 'index_targets', id: optional.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        // Reproduce an unresolved pre-consolidation link outside managed Content.
        await sql.unsafe('DELETE FROM index_targets WHERE id=$1', [optional.id])
        await expect(runtime.api.reindexReferences({ model: 'index_sources', context: { actor: { type: 'system', id: 'test' } } }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT', issues: [expect.objectContaining({ documentId: source.id, field: 'weak' })] })
        const unresolvedWeak = await sql.unsafe('SELECT target_id,weak FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2 AND weak=true', ['index_sources', source.id])
        expect(unresolvedWeak).toEqual([{ target_id: optional.id, weak: true }])

        // Simulate an interrupted/manual index rebuild: readiness is invalidated and the row is absent.
        await sql.unsafe('DELETE FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2', ['index_sources', source.id])
        await sql.unsafe('DELETE FROM aonida_content.content_reference_index_state WHERE model=$1', ['index_sources'])
        expect((await diagnostics()).checks.find(item => item.capability === 'references')).toMatchObject({ status: 'degraded' })
        await expect(runtime.api.delete({ atomic: true, model: 'index_sources', id: source.id })).resolves.toBe(true)
        // Recreate authoritative content and run the explicit repair; it must rebuild from persisted documents.
        const replacement = await runtime.api.create({ model: 'index_sources', data: { title: 'Replacement', strong: second.id } })
        await expect(runtime.api.delete({ atomic: true, model: 'index_targets', id: second.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.reindexReferences({ model: 'index_sources', context: { actor: { type: 'system', id: 'test' } } }))
          .resolves.toMatchObject({ model: 'index_sources', documents: 2, references: 3 })
        expect((await diagnostics()).checks.find(item => item.capability === 'references')).toMatchObject({ status: 'healthy' })
        expect(await sql.unsafe('SELECT target_id FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2', ['index_sources', replacement.id]))
          .toEqual([{ target_id: second.id }])
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('reference-index failure rolls back the document write and the prior index rows', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const first = await runtime.api.create({ model: 'index_targets', data: { title: 'First' } })
        const second = await runtime.api.create({ model: 'index_targets', data: { title: 'Second' } })
        const source = await runtime.api.create({ model: 'index_sources', data: { title: 'Before', strong: first.id } })

        await sql.unsafe(`CREATE FUNCTION reject_reference_index_write() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'injected reference index failure'; END $$`)
        await sql.unsafe(`CREATE TRIGGER reject_reference_index_write BEFORE INSERT ON aonida_content.content_reference_index
          FOR EACH ROW EXECUTE FUNCTION reject_reference_index_write()`)
        await expect(runtime.api.update({ atomic: true, model: 'index_sources', id: source.id, data: { title: 'After', strong: second.id } }))
          .rejects.toThrow()

        await expect(runtime.api.findById({ model: 'index_sources', id: source.id })).resolves.toMatchObject({ title: 'Before', strong: first.id })
        const index = await sql.unsafe('SELECT target_id,weak FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2', ['index_sources', source.id])
        expect(index).toEqual([{ target_id: first.id, weak: false }])

        await sql.unsafe('DROP TRIGGER reject_reference_index_write ON aonida_content.content_reference_index')
        await sql.unsafe('DROP FUNCTION reject_reference_index_write()')
        await expect(runtime.api.update({ atomic: true, model: 'index_sources', id: source.id, data: { title: 'After', strong: second.id } }))
          .resolves.toMatchObject({ title: 'After', strong: second.id })
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('many-valued duplicate references produce a stable deduplicated dependency index', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const first = await runtime.api.create({ model: 'index_targets', data: { title: 'First' } })
        const second = await runtime.api.create({ model: 'index_targets', data: { title: 'Second' } })
        await expect(runtime.api.create({ model: 'index_sources', data: { title: 'Duplicate', many: [first.id, first.id, second.id] } }))
          .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        await sql`CREATE TABLE insert_batches (size integer)`
        await sql`CREATE FUNCTION count_batch() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN INSERT INTO insert_batches SELECT count(*) FROM batch; RETURN NULL; END $$`
        await sql`CREATE TRIGGER measure AFTER INSERT ON index_sources_many_relations
          REFERENCING NEW TABLE AS batch FOR EACH STATEMENT EXECUTE FUNCTION count_batch()`
        await sql`CREATE TRIGGER measure_projection AFTER INSERT ON aonida_content.content_reference_index
          REFERENCING NEW TABLE AS batch FOR EACH STATEMENT EXECUTE FUNCTION count_batch()`
        const source = await runtime.api.create({ model: 'index_sources', data: { title: 'Source', many: [first.id, second.id] } })
        const rows = await sql.unsafe(`SELECT target_id,path FROM aonida_content.content_reference_index
          WHERE source_model=$1 AND source_id=$2 AND path='many' ORDER BY target_id`, ['index_sources', source.id])
        expect(rows).toEqual([{ target_id: first.id, path: 'many' }, { target_id: second.id, path: 'many' }])
        await expect(runtime.api.delete({ atomic: true, model: 'index_targets', id: first.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.delete({ atomic: true, model: 'index_targets', id: second.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        expect(await sql`SELECT size FROM insert_batches`).toEqual([{ size: 2 }, { size: 2 }])
        const third = await runtime.api.create({ model: 'index_targets', data: { title: 'Third' } })
        expect(await sql`SELECT size FROM insert_batches WHERE size = 0`).toEqual([])
        await sql`DROP TRIGGER measure_projection ON aonida_content.content_reference_index`
        const selection = fc.shuffledSubarray([first.id, second.id, third.id])
        await fc.assert(fc.asyncProperty(fc.array(selection, { minLength: 1, maxLength: 5 }), async sequence => {
          for (const many of sequence) {
            await runtime.api.update({ atomic: true, model: 'index_sources', id: source.id, data: { many } })
            const stored = await sql`SELECT target_id,position FROM index_sources_many_relations WHERE source_id=${source.id} ORDER BY position`
            expect(stored).toEqual(many.map((target_id, position) => ({ target_id, position })))
            const projected = await sql`SELECT target_id FROM aonida_content.content_reference_index
              WHERE source_model='index_sources' AND source_id=${source.id} AND path='many'`
            expect(projected.map(row => row.target_id).sort()).toEqual([...many].sort())
          }
        }), { seed: 1534, numRuns: 8 })
        expect(await sql`SELECT size FROM insert_batches WHERE size = 0`).toEqual([])
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('reference reindexing fails closed while an independent transaction owns the index lock', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const target = await runtime.api.create({ model: 'index_targets', data: { title: 'Target' } })
        const source = await runtime.api.create({ model: 'index_sources', data: { title: 'Source', strong: target.id } })
        let signalReady!: () => void
        let allowCommit!: () => void
        const ready = new Promise<void>(resolve => { signalReady = resolve })
        const hold = new Promise<void>(resolve => { allowCommit = resolve })
        const holder = sql.begin(async transaction => {
          await transaction.unsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, ['tbd-content-reference-index/index_sources'])
          signalReady()
          await hold
        })
        await ready
        await expect(runtime.api.reindexReferences({ model: 'index_sources', context: { actor: { type: 'system', id: 'test' } } }))
          .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
        allowCommit()
        await holder
        await expect(runtime.api.reindexReferences({ model: 'index_sources', context: { actor: { type: 'system', id: 'test' } } }))
          .resolves.toMatchObject({ documents: 1, references: 1 })
        expect(await sql.unsafe(`SELECT target_id FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2`, ['index_sources', source.id]))
          .toEqual([{ target_id: target.id }])
      } finally { await runtime.close() }
    })
  }, 60_000)
})
