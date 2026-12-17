import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../src/application/app-services.js'
import { createAppHost } from '../src/application/instance.js'
import { defineModel, text } from '../src/models/declarations.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { login } from './testing/workflows.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const bytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const image = (name) => new File([bytes], name, { type: 'image/png' })
const recipe = { kind: 'image', output: { format: 'image/png' } }

async function library(run) {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const models = [
      defineModel({
        name: 'asset',
        localization: 'none',
        upload: { mimeTypes: ['image/png'] },
        fields: { title: text({ required: true }) },
      }),
    ]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const orm = await MikroORM.init({
      clientUrl: url,
      entities: buildEntitySchemas(schema),
      pool: { min: 0, max: 2 },
    })
    try {
      await orm.schema.create()
    } finally {
      await orm.close()
    }
    const storage = fakeStorage()
    const failures = new Set()
    const failedDeletes = new Set()
    const adapter = {
      ...storage.adapter,
      async delete(key) {
        if (failedDeletes.has(key)) throw new Error('Delete unavailable')
        return storage.adapter.delete(key)
      },
      async stat(key) {
        if (failures.has(key)) throw new Error('Storage unavailable')
        return storage.adapter.stat(key)
      },
    }
    const host = await createAppHost(
      {
        models,
        database: { url, migrations: playgroundMigrations },
        providers: { storage: { default: adapter } },
      },
      { production: false },
    )
    try {
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const options = { actor: await login(host, credentials.email, credentials.password) }
      const media = host.app.media
      const upload = async (name, title) => {
        const { document } = await media.upload({ file: image(name), data: { title } }, options)
        return { model: 'asset', id: document.id }
      }
      await run({ sql, options, media, upload, storage, failures, failedDeletes })
    } finally {
      await host.close()
    }
  })
}

test(
  'catalog filtering, range reads and deletion keep original and rendition identities separate',
  () =>
    library(async ({ media, options, upload, storage }) => {
      const z = await upload('zebra.png', 'Zebra')
      const a = await upload('ant.png', 'Ant')
      const list = (input) => media.list({ models: ['asset'], ...input }, options)
      expect(await list({ sort: 'filename', limit: 1, page: 2 })).toMatchObject({
        total: 2,
        docs: [{ ...z, filename: 'zebra.png' }],
      })
      expect(
        await list({
          search: 'ant',
          kinds: ['image'],
          minBytes: bytes.length,
          maxBytes: bytes.length,
        }),
      ).toMatchObject({
        total: 1,
        docs: [{ ...a, file: { width: 1, height: 1, size: bytes.length } }],
      })
      expect((await list({ maxBytes: bytes.length - 1 })).total).toBe(0)
      expect((await list({ kinds: ['video'] })).total).toBe(0)
      expect(await media.listVisual({ model: 'asset', search: 'Zebra' }, options)).toMatchObject({
        hasNext: false,
        docs: [{ document: { id: z.id, title: 'Zebra' } }],
      })
      expect((await media.usage(a, options)).docs).toEqual([])
      for (const input of [
        { limit: 101 },
        { page: 0 },
        { search: 'a\0b' },
        { sort: 'unknown' },
        { minBytes: 10, maxBytes: 1 },
        { from: '2026-03-01', to: '2026-02-01' },
        { filterExpression: { type: 'invalid' } },
      ])
        await expect(list(input)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const rendition = await media.createRendition(
        { ...z, recipe, body: image('small.png').stream(), filename: 'small.png' },
        options,
      )
      const derived = { ...z, renditionId: rendition.renditionId }
      expect(await media.renditions(z, options)).toMatchObject([derived])
      for (const target of [z, derived]) {
        const result = await media.get({ ...target, start: 1, end: 5 }, options)
        expect(result).not.toHaveProperty('key')
        expect(Buffer.from(await new Response(result.body).arrayBuffer())).toEqual(
          bytes.subarray(1, 6),
        )
      }
      expect(await media.get({ ...a, renditionId: rendition.renditionId }, options)).toBeNull()
      await expect(media.deleteMany([z, z], options)).rejects.toMatchObject({
        code: 'INVALID_OPERATION',
      })
      expect((await list({})).total).toBe(2)
      expect(await media.deleteMany([z, a], options)).toMatchObject(
        [z, a].map((asset) => ({
          ...asset,
          status: 'blocked',
          errorReason: 'mediaReferenceIndexUnavailable',
        })),
      )
      expect((await media.reconcile({}, options)).issues).toEqual([])
      expect(await media.deleteMany([z, a], options)).toMatchObject([
        { ...z, status: 'deleted' },
        { ...a, status: 'deleted' },
      ])
      expect((await list({})).total).toBe(0)
      expect(await media.get(derived, options)).toBeNull()
      for (const { key } of storage.calls.all.filter((call) => call.method === 'put'))
        expect(await storage.adapter.stat(key)).toBeNull()
    }),
  60000,
)

test(
  'failed uploads clean reservations and reconciliation distinguishes missing objects from unavailable storage',
  () =>
    library(async ({ sql, media, options, upload, storage, failures }) => {
      for (const file of [
        new File([], 'empty.png'),
        new File(['broken'], 'fake.png', { type: 'image/png' }),
      ])
        await expect(
          media.upload({ file, data: { title: 'Invalid' } }, options),
        ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(storage.calls.all.filter((call) => call.method === 'put')).toHaveLength(0)
      await expect(
        media.upload({ file: image('invalid.png'), data: { title: null } }, options),
      ).rejects.toThrow(/title/i)
      const original = storage.calls.all.find((call) => call.method === 'put')
      expect((await media.reconcile({}, options)).issues).toMatchObject([{ status: 'staged' }])
      await sql`UPDATE aonida_media.media SET created_at=now()-interval '2 hours' WHERE state='staged'`
      expect((await media.reconcile({}, options)).cleaned).toHaveLength(1)
      expect(await storage.adapter.stat(original.key)).toBeNull()
      expect((await media.list({ models: ['asset'] }, options)).total).toBe(0)
      storage.calls.clear()
      const intact = await upload('available.png', 'Available')
      const missing = await upload('gone.png', 'Missing')
      const [first, second] = storage.calls.all.filter((call) => call.method === 'put')
      failures.add(first.key)
      await storage.adapter.delete(second.key)
      const report = await media.reconcile({}, options)
      expect(report.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ ...intact, status: 'storage-unavailable' }),
          expect.objectContaining({ ...missing, status: 'missing' }),
        ]),
      )
      failures.clear()
      expect(await media.get(missing, options)).toBeNull()
      expect(await media.stat(intact, options)).toMatchObject({ size: bytes.length })
      const retry = await media.reconcile({}, options)
      expect(retry.issues.map((issue) => issue.id)).not.toContain(intact.id)
      expect((await media.list({ models: ['asset'] }, options)).total).toBe(2)
    }),
  60000,
)

async function derive(media, asset, options) {
  const { renditionId } = await media.createRendition(
    { ...asset, recipe, body: image('preview.png').stream(), filename: 'preview.png' },
    options,
  )
  return { ...asset, renditionId }
}

test(
  'rendition reads never substitute the original when a provider or object disappears',
  () =>
    library(async ({ sql, media, options, upload, storage, failures }) => {
      const asset = await upload('original.png', 'Original')
      const derived = await derive(media, asset, options)
      const [, preview] = storage.calls.all.filter((c) => c.method === 'put')
      expect(await media.stat(derived, options)).toMatchObject({
        filename: 'preview.png',
        width: 1,
        height: 1,
      })
      expect(await media.stat({ ...asset, renditionId: 'unknown' }, options)).toBeNull()
      await sql`UPDATE aonida_media.media_renditions SET storage='retired'`
      expect(await media.stat(derived, options)).toBeNull()
      expect(await media.get(derived, options)).toBeNull()
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: derived.renditionId, status: 'storage-unavailable' }),
      )
      await sql`UPDATE aonida_media.media_renditions SET storage=${storage.adapter.id}`
      failures.add(preview.key)
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: derived.renditionId, status: 'storage-unavailable' }),
      )
      failures.clear()
      await storage.adapter.delete(preview.key)
      expect(await media.get(derived, options)).toBeNull()
      expect(await media.stat(derived, options)).toBeNull()
      expect((await media.reconcile({}, options)).issues).toContainEqual(
        expect.objectContaining({ id: derived.renditionId, status: 'missing' }),
      )
      expect(await media.stat(asset, options)).toMatchObject({ filename: 'original.png' })
    }),
  60000,
)

test(
  'failed cleanup preserves a retryable journal while unrelated deletes commit',
  () =>
    library(async ({ sql, media, options, upload, storage, failedDeletes }) => {
      const asset = await upload('original.png', 'Original')
      const derived = await derive(media, asset, options)
      const other = await upload('other.png', 'Other')
      const [original, preview, otherObject] = storage.calls.all.filter((c) => c.method === 'put')
      await expect(media.reconcile({ stagedGraceMs: 999 }, options)).rejects.toThrow(/1000/)
      await media.reconcile({}, options)
      failedDeletes.add(preview.key)
      expect(await media.deleteMany([asset, other], options)).toMatchObject([
        { ...asset, status: 'pending' },
        { ...other, status: 'deleted' },
      ])
      expect(await storage.adapter.stat(original.key)).toBeNull()
      expect(await storage.adapter.stat(otherObject.key)).toBeNull()
      expect(await storage.adapter.stat(preview.key)).not.toBeNull()
      expect(await media.stat(derived, options)).toBeNull()
      const report = await media.reconcile({}, options)
      expect(report.issues).toContainEqual(
        expect.objectContaining({ id: asset.id, status: 'cleanup-failed' }),
      )
      expect(await sql`SELECT state FROM aonida_media.media`).toEqual([{ state: 'pending' }])
      expect(await sql`SELECT rendition_id FROM aonida_media.media_renditions`).toEqual([
        { rendition_id: derived.renditionId },
      ])
      failedDeletes.clear()
      expect(await media.reconcile({}, options)).toMatchObject({ cleaned: [asset], issues: [] })
      expect(await storage.adapter.stat(preview.key)).toBeNull()
      expect(await sql`SELECT state FROM aonida_media.media_renditions`).toEqual([])
      expect(await media.reconcile({}, options)).toMatchObject({ cleaned: [], issues: [] })
    }),
  60000,
)
