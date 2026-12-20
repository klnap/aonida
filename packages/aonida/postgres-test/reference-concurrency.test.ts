import { MikroORM } from '@mikro-orm/postgresql'
import { describe, expect, test } from 'vite-plus/test'
import { createAppServices } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { Model, media, text } from '../src/models/declarations.js'
import { createDocumentId } from '../src/models/identity.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const models = [
  { id: 'reference_targets', localization: 'none' as const, fields: [{ name: 'title', type: 'text' as const }] },
  { id: 'reference_sources', localization: 'none' as const, fields: [
    { name: 'title', type: 'text' as const },
    { name: 'target', type: 'relationship' as const, relationTo: 'reference_targets', localized: false },
  ] },
]

describe('PostgreSQL reference lifecycle concurrency', () => {
  test('an uncommitted assignment blocks deletion, then committed index state protects the target', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }

      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const target = await runtime.api.create({ model: 'reference_targets', data: { title: 'Target' } })
        const source = await runtime.api.create({ model: 'reference_sources', data: { title: 'Source' } })
        await runtime.api.reindexReferences({ model: 'reference_sources', context: { actor: { type: 'system', id: 'test' } } })
        let signalReady!: () => void
        let allowCommit!: () => void
        const ready = new Promise<void>(resolve => { signalReady = resolve })
        const hold = new Promise<void>(resolve => { allowCommit = resolve })
        const assignment = runtime.api.transaction(async transaction => {
          await transaction.update({ atomic: true, model: 'reference_sources', id: source.id, data: { target: target.id } })
          signalReady()
          await hold
        })
        await ready

        // The assignment owns an independent PostgreSQL transaction and has
        // already written both the source row and reverse-reference index.
        // Deletion must fail closed while those changes are uncommitted.
        await expect(runtime.api.delete({ atomic: true, model: 'reference_targets', id: target.id }))
          .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
        allowCommit()
        await assignment

        // A fresh transaction sees the committed reverse index and rejects the
        // deletion instead of relying on the earlier in-flight observation.
        await expect(runtime.api.delete({ atomic: true, model: 'reference_targets', id: target.id }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        const orphanRows = await sql.unsafe(`SELECT s.id FROM reference_sources s
          LEFT JOIN reference_targets t ON t.id = s.target
          WHERE s.target IS NOT NULL AND t.id IS NULL`)
        expect(orphanRows).toHaveLength(0)
        const [targetStillExists] = await sql.unsafe("SELECT id FROM reference_targets WHERE id=$1", [target.id])
        const [referencesRemain] = await sql.unsafe("SELECT count(*)::int AS count FROM reference_sources WHERE target=$1", [target.id]) as { count: number }[]
        expect(targetStillExists).toBeDefined()
        expect(Number(referencesRemain?.count)).toBe(1)
        const indexed = await sql.unsafe('SELECT target_id,weak FROM aonida_content.content_reference_index WHERE source_model=$1 AND source_id=$2', ['reference_sources', source.id])
        expect(indexed).toEqual([{ target_id: target.id, weak: false }])
      } finally {
        await runtime.close()
      }
    })
  }, 60_000)

  test('concurrent writes to one document fail closed and preserve the committed version', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const versionedModels = [{ id: 'versioned_records', lifecycle: { drafts: true, revisions: true }, localization: 'none' as const,
        fields: [{ name: 'title', type: 'text' as const }] }]
      const schema = compilePostgresSchema(compileAppSchema({ models: versionedModels }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models: versionedModels, database: postgres({ url, maxConnections: 8 }) })
      try {
        const created = await runtime.api.create({ model: 'versioned_records', data: { title: 'Original' } })
        const version = created.version
        if (version === undefined) throw new Error('Missing working version')
        let signalReady!: () => void
        let allowCommit!: () => void
        const ready = new Promise<void>(resolve => { signalReady = resolve })
        const hold = new Promise<void>(resolve => { allowCommit = resolve })
        const firstWrite = runtime.api.transaction(async transaction => {
          await transaction.update({ model: 'versioned_records', id: created.id, expectedVersion: version, data: { title: 'First' } })
          signalReady()
          await hold
        })
        await ready
        await expect(runtime.api.update({ model: 'versioned_records', id: created.id, expectedVersion: version, data: { title: 'Second' } }))
          .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
        allowCommit()
        await firstWrite
        await expect(runtime.api.update({ model: 'versioned_records', id: created.id, expectedVersion: version, data: { title: 'Stale' } }))
          .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        await expect(runtime.api.findById({ model: 'versioned_records', id: created.id })).resolves.toMatchObject({ title: 'First' })
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('independent edits can share a target and Media while a competing source edit is rejected', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const asset = Model.collection({ name: 'asset', localization: 'none', upload: true, fields: { title: text() } })
      const story = Model.collection({ name: 'story', localization: 'none', fields: { title: text(), cover: media() } })
      const config = { models: [...models, asset, story], database: postgres({ url, maxConnections: 4 }) }
      const schema = compilePostgresSchema(compileAppSchema(config))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
      try { await orm.schema.create() } finally { await orm.close() }
      const app = await createAppServices(config)
      const peer = await createAppServices({ ...config, database: postgres({ url, maxConnections: 4 }) })
      try {
        const assetId = 'asset_01m9qxh9chen8t6p536wzprsvs'
        await sql`INSERT INTO asset (id) VALUES (${assetId})`
        await sql`INSERT INTO aonida_media.media (model,id,storage,object_key,state,kind,created_at)
          VALUES ('asset',${assetId},'original','image.jpg','ready','image',now())`
        const cover = { model: 'asset', assetId }
        const target = await app.api.create({ model: 'reference_targets', data: { title: 'Target' } })
        const source = () => app.api.create({ model: 'reference_sources', data: { title: 'Before' } })
        const first = await source()
        const second = await source()
        const createStory = () => app.api.create({ model: 'story', data: { title: 'Before' } })
        const left = await createStory()
        const right = await createStory()
        const assign = { atomic: true as const, model: 'reference_sources', data: { target: target.id } }
        const attach = { atomic: true as const, model: 'story', data: { cover } }
        await app.api.transaction(async tx => {
          await tx.update({ ...assign, id: first.id })
          await tx.update({ ...attach, id: left.id })
          expect(await sql`SELECT pg_try_advisory_xact_lock(741129, 9) AS maintenance`).toEqual([{ maintenance: false }])
          await peer.api.update({ ...assign, id: second.id })
          await peer.api.update({ ...attach, id: right.id })
          await expect(peer.api.update({ atomic: true, model: 'story', id: left.id, data: { title: 'Rejected' } }))
            .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
        })
        expect(await sql`SELECT pg_try_advisory_xact_lock(741129, 9) AS maintenance`).toEqual([{ maintenance: true }])
        expect(await peer.api.findById({ model: 'story', id: left.id })).toMatchObject({ title: 'Before', cover })
        await peer.api.update({ atomic: true, model: 'story', id: left.id, data: { title: 'Reviewed' } })
        expect(await sql`SELECT count(*)::int AS n FROM aonida_content.content_reference_index
          WHERE target_id=${target.id} AND source_model='reference_sources'`).toEqual([{ n: 2 }])
        expect(await sql`SELECT count(*)::int AS n FROM aonida_media.media_reference
          WHERE asset_id=${assetId} AND owner_model='story'`).toEqual([{ n: 2 }])
      } finally { await peer.close(); await app.close() }
    })
  }, 60_000)

  test('self references and circular strong references remain indexed and deletion protected', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const nodeModels = [{ id: 'reference_nodes', localization: 'none' as const, fields: [
        { name: 'title', type: 'text' as const },
        { name: 'related', type: 'relationship' as const, relationTo: 'reference_nodes', localized: false },
      ] }]
      const schema = compilePostgresSchema(compileAppSchema({ models: nodeModels }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models: nodeModels, database: postgres({ url, maxConnections: 8 }) })
      try {
        const selfId = createDocumentId()
        const self = await runtime.api.create({ model: 'reference_nodes', id: selfId, data: { title: 'Self', related: selfId } })
        const other = await runtime.api.create({ model: 'reference_nodes', data: { title: 'Other' } })
        await runtime.api.update({ atomic: true, model: 'reference_nodes', id: self.id, data: { related: other.id } })
        await runtime.api.update({ atomic: true, model: 'reference_nodes', id: other.id, data: { related: self.id } })

        const references = await sql.unsafe(`SELECT source_id,target_id FROM aonida_content.content_reference_index
          WHERE source_model='reference_nodes' AND target_model='reference_nodes' ORDER BY source_id`)
        expect(references).toEqual([
          { source_id: self.id, target_id: other.id },
          { source_id: other.id, target_id: self.id },
        ].sort((a, b) => a.source_id.localeCompare(b.source_id)))
        await expect(runtime.api.delete({ atomic: true, model: 'reference_nodes', id: self.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.delete({ atomic: true, model: 'reference_nodes', id: other.id })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('concurrent publication of a strong reference and target unpublication cannot remove the required target', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const publishingModels = [
        { id: 'published_targets', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [{ name: 'title', type: 'text' as const, localized: true }] },
        { id: 'published_sources', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'title', type: 'text' as const, localized: true },
          { name: 'target', type: 'relationship' as const, relationTo: 'published_targets', localized: false },
        ] },
      ]
      const schema = compilePostgresSchema(compileAppSchema({ models: publishingModels }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models: publishingModels, database: postgres({ url, maxConnections: 8 }) })
      try {
        const target = await runtime.api.create({ model: 'published_targets', locale: 'en', data: { title: 'Target' } })
        const source = await runtime.api.create({ model: 'published_sources', locale: 'en', data: { title: 'Source', target: target.id } })
        const targetVersion = (await runtime.api.getLifecycleMetadata({ model: 'published_targets', ids: [target.id] }))[0]!.version
        const publishedTarget = await runtime.api.publish({ model: 'published_targets', id: target.id, locale: 'en', expectedVersion: targetVersion })
        if (source.version === undefined || publishedTarget.version === undefined) throw new Error('Missing publication version')
        const edit = { model: 'published_sources', id: source.id, locale: 'en', expectedVersion: source.version }
        const peer = await createAppServices({ models: publishingModels, database: postgres({ url }) })
        try {
          await runtime.api.transaction(async tx => {
            await tx.update({ ...edit, data: { title: 'Edited' } })
            await expect(peer.api.publish(edit)).rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
          })
          await expect(peer.api.publish(edit)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        } finally { await peer.close() }
        const sourceVersion = (await runtime.api.getLifecycleMetadata({ model: 'published_sources', ids: [source.id] }))[0]!.version

        let signalReady!: () => void
        let allowCommit!: () => void
        const ready = new Promise<void>(resolve => { signalReady = resolve })
        const hold = new Promise<void>(resolve => { allowCommit = resolve })
        const publication = runtime.api.transaction(async transaction => {
          await transaction.publish({ model: 'published_sources', id: source.id, locale: 'en', expectedVersion: sourceVersion })
          signalReady()
          await hold
        })
        await ready
        await expect(runtime.api.unpublish({ model: 'published_targets', id: target.id, locale: 'en', expectedVersion: publishedTarget.version }))
          .rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
        allowCommit()
        await publication
        expect(await runtime.api.findById({ model: 'published_sources', id: source.id, locale: 'en', stage: 'published' }))
          .toMatchObject({ title: 'Edited', target: target.id })
        await expect(runtime.api.unpublish({ model: 'published_targets', id: target.id, locale: 'en', expectedVersion: publishedTarget.version }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.findById({ model: 'published_targets', id: target.id, locale: 'en', stage: 'published' })).resolves.toMatchObject({ title: 'Target' })
        expect(await sql.unsafe(`SELECT count(*)::int AS count FROM aonida_content.content_reference_index
          WHERE source_model='published_sources' AND source_id=$1 AND target_id=$2 AND stage='published'`, [source.id, target.id]))
          .toEqual([{ count: 1 }])
      } finally { await runtime.close() }
    })
  }, 60_000)
})
