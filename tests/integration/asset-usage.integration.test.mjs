import { readFile } from 'node:fs/promises'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { Model, text, media as mediaField, richText } from '../../packages/aonida/src/models/declarations.js'
import { fakeStorage } from '../../packages/aonida/src/testing/fakes.js'
import { compilePostgresSchema, diffSchema, migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const bytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const image = (name) => new File([bytes], name, { type: 'image/png' })

function withAssetOwner(owner, run) {
  return withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const asset = Model({
      name: 'asset', localization: 'none', upload: { mimeTypes: ['image/png', 'video/mp4'] },
      schema: { title: text({ required: true }) },
    })
    const storage = fakeStorage()
    const failedDeletes = new Set()
    const adapter = {
      ...storage.adapter,
      async delete(key) {
        if (failedDeletes.has(key)) throw new Error('Delete unavailable')
        await storage.adapter.delete(key)
      },
    }
    const config = { models: owner ? [asset, owner] : [asset], providers: { storage: { default: adapter } } }
    const plan = await diffSchema({ url, schema: compilePostgresSchema(compileAppSchema(config)) })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const host = await createAppHost({ ...config, database: { url, migrations: playgroundMigrations } }, { production: false })
    try {
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const origin = 'http://127.0.0.1:4178'
      const response = await host.authentication.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(credentials),
      }), '127.0.0.1')
      expect(response.status).toBe(200)
      const cookie = response.headers.getSetCookie().map(item => item.split(';', 1)[0]).join('; ')
      const auth = await host.app.auth.authenticate(new Request(origin, { headers: { cookie } }))
      expect(auth.status).toBe('ok')
      const options = { actor: auth.actor }
      const media = host.app.media
      const upload = async (name, title) => {
        const file = name.endsWith('.mp4')
          ? new File([await readFile(new URL('../../packages/modules/media/fixtures/metadata-video.mp4', import.meta.url))], name, { type: 'video/mp4' })
          : image(name)
        const { document } = await media.upload({ file, data: { title } }, options)
        return { model: 'asset', id: document.id }
      }
      await run({ host, media, upload, options, sql, storage, failedDeletes })
    } finally { await host.close() }
  })
}

test('localized gallery usage keeps stable item identities across reorder and hides denied records', () => {
  const gallery = Model({
    name: 'localizedGallery',
    localization: 'field',
    access: { read: { title: { eq: 'Visible' } } },
    schema: {
      title: text({ required: false }),
      gallery: mediaField({ required: false, many: true, localized: true }),
    },
  })
  return withAssetOwner(gallery, async ({ host, options, upload }) => {
    const asset = await upload('localized.png', 'Localized')
    const usage = { model: asset.model, assetId: asset.id, alt: 'Same source twice' }
    const restrictedAsset = await upload('restricted.png', 'Restricted')
    const restrictedUsage = { model: restrictedAsset.model, assetId: restrictedAsset.id }
    const api = host.services.api
    const english = await api.create({ model: 'localizedGallery', locale: 'en',
      data: { title: 'Visible', gallery: [{ asset: usage }, { asset: usage }] } })
    const polish = await api.createLocale({ model: 'localizedGallery', id: english.id, locale: 'pl',
      expectedVersion: english.version, data: { gallery: [{ asset: usage }, { asset: usage }] } })
    await api.create({ model: 'localizedGallery', locale: 'en',
      data: { title: 'Private', gallery: [{ asset: restrictedUsage }, { asset: restrictedUsage }] } })

    const visible = await host.services.media.usage({ model: asset.model, id: asset.id })
    expect(visible).toMatchObject({ total: 4, documents: 1, working: 4, published: 0 })
    const locales = Object.groupBy(visible.docs, row => row.locale)
    expect(locales.en).toHaveLength(2)
    expect(locales.pl).toHaveLength(2)
    const englishIds = english.gallery.map(item => item.id)
    const polishIds = polish.gallery.map(item => item.id)
    expect(new Set(englishIds).size).toBe(2)
    expect(new Set(polishIds).size).toBe(2)
    for (const [locale, ids] of [['en', englishIds], ['pl', polishIds]]) {
      const entries = visible.docs.filter(row => row.locale === locale)
      expect(entries.map(row => row.path).sort()).toEqual(ids.map(id => `gallery[${id}].asset`).sort())
      expect(new Set(entries.map(row => row.occurrenceId)).size).toBe(2)
    }

    const reordered = await api.update({ model: 'localizedGallery', id: english.id, locale: 'en',
      expectedVersion: polish.version, data: { gallery: [...english.gallery].reverse() } })
    expect(reordered.gallery.map(item => item.id)).toEqual([...englishIds].reverse())
    const afterReorder = await host.services.media.usage({ model: asset.model, id: asset.id })
    expect(afterReorder.docs.filter(row => row.locale === 'en').map(row => row.path).sort())
      .toEqual(englishIds.map(id => `gallery[${id}].asset`).sort())
    expect(afterReorder.total).toBe(4)
    await api.update({ model: 'localizedGallery', id: english.id, locale: 'pl',
      expectedVersion: reordered.version, data: { gallery: [polish.gallery[0]] } })
    const afterRemoval = await host.services.media.usage({ model: asset.model, id: asset.id })
    expect(afterRemoval.total).toBe(3)
    expect(afterRemoval.docs.filter(row => row.locale === 'pl').map(row => row.path))
      .toEqual([`gallery[${polishIds[0]}].asset`])

    expect(await host.services.media.usage({ model: restrictedAsset.model, id: restrictedAsset.id }))
      .toMatchObject({ total: 0, documents: 0, working: 0 })
    expect(await host.services.media.deleteMany([{ model: restrictedAsset.model, id: restrictedAsset.id }], options))
      .toMatchObject([{ status: 'blocked', reason: 'assetReferenced' }])
  })
}, 60000)

test('rich text posters, framing and immutable revisions share one occurrence ledger', () => {
  const story = Model({
    name: 'mediaLedgerStory', localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    schema: {
      hero: mediaField({ required: false, localized: false }),
      body: richText({ required: false, localized: true, editor: { features: ['media'] } }),
    },
  })
  return withAssetOwner(story, async ({ host, media, options, upload, sql }) => {
    const imageAsset = await upload('ledger-image.png', 'Image')
    const videoAsset = await upload('ledger-video.mp4', 'Video')
    const replacement = await upload('ledger-replacement.png', 'Replacement')
    const image = { model: imageAsset.model, assetId: imageAsset.id,
      framing: { crop: { x: 0.1, y: 0.2, width: 0.7, height: 0.6 } }, alt: 'Localized crop' }
    const video = { model: videoAsset.model, assetId: videoAsset.id,
      poster: { model: imageAsset.model, assetId: imageAsset.id,
        framing: { crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.75 } } } }
    const body = { type: 'doc', content: [
      { type: 'mediaImage', attrs: { id: 'hero-node', usage: image } },
      { type: 'mediaVideo', attrs: { id: 'video-node', usage: video } },
    ] }
    const api = host.services.api
    const document = await api.create({ model: 'mediaLedgerStory', locale: 'en',
      data: { hero: image, body } })
    const key = { model: 'mediaLedgerStory', id: document.id, locale: 'en' }
    await api.publish({ ...key, expectedVersion: document.version })
    await api.update({ ...key, expectedVersion: document.version + 1,
      data: { hero: { model: replacement.model, assetId: replacement.id }, body } })

    const usage = await host.services.media.usage({ model: imageAsset.model, id: imageAsset.id, limit: 50 })
    expect(usage.docs.map(row => [row.scope, row.path])).toEqual(expect.arrayContaining([
      ['published', 'hero'], ['working', 'body{hero-node}'],
      ['working', 'body{video-node}.poster'], ['revision', 'hero'],
    ]))
    expect(usage.historical).toBeGreaterThan(0)
    const current = await api.findById(key)
    expect(current.body).toEqual(body)
    // Rich Text owns embedded usage data. Its index stores occurrence paths,
    // while declared Media fields store their framing in media_reference.
    const refs = await sql`SELECT path, field, usage FROM public.media_reference
      WHERE asset_model=${imageAsset.model} AND asset_id=${imageAsset.id}
        AND owner_model='mediaLedgerStory' AND owner_id=${document.id} AND scope='working' ORDER BY path`
    expect(refs).toEqual([
      { path: 'body{hero-node}', field: null, usage: null },
      { path: 'body{video-node}.poster', field: null, usage: null },
    ])
    const published = await api.findById({ ...key, stage: 'published' })
    expect(published.hero).toEqual(image)
    for (const snapshot of [current, published]) {
      const byId = new Map(snapshot.body.content.map(node => [node.attrs.id, node.attrs.usage]))
      expect(byId.get('hero-node')).toEqual(image)
      expect(byId.get('video-node').poster).toEqual(video.poster)
    }
    expect(await media.deleteMany([imageAsset], options)).toMatchObject([
      { status: 'blocked', reason: 'assetReferenced' },
    ])
  })
}, 60000)

test('replacement keeps an invalidated rendition hidden until failed cleanup can retry', () =>
  withAssetOwner(undefined, async ({ media, options, upload, sql, storage, failedDeletes }) => {
    const asset = await upload('original.png', 'Original')
    const original = await media.inspect(asset, options)
    const recipe = { kind: 'image', output: { format: 'image/png' } }
    const { renditionId } = await media.createRendition(
      { ...asset, recipe, body: image('preview.png').stream(), filename: 'preview.png' }, options,
    )
    const preview = { ...asset, renditionId }
    const pending = () => sql`SELECT state, object_key FROM public.media_renditions
      WHERE model=${asset.model} AND asset_id=${asset.id} AND rendition_id=${preview.renditionId}`
    const [{ object_key: key }] = await pending()
    failedDeletes.add(key)
    const next = await media.replace({
      ...asset, expectedSourceVersion: original.sourceVersion,
      file: new File([bytes, 'next'], 'next.png', { type: 'image/png' }),
    }, options)
    expect(next.sourceVersion).not.toBe(original.sourceVersion)
    expect((await media.reconcile({}, options)).issues).toContainEqual(
      expect.objectContaining({ id: preview.renditionId, status: 'cleanup-failed' }),
    )
    expect(await pending()).toEqual([{ state: 'pending', object_key: key }])
    expect(await storage.adapter.stat(key)).not.toBeNull()
    expect(await media.get(preview, options)).toBeNull()
    expect(await media.renditions(asset, options)).toEqual([])

    failedDeletes.clear()
    await media.reconcile({}, options)
    expect(await pending()).toEqual([])
    expect(await storage.adapter.stat(key)).toBeNull()
    expect((await media.inspect(asset, options)).sourceVersion).toBe(next.sourceVersion)
    const retained = await media.get({ ...asset, sourceVersion: original.sourceVersion }, options)
    expect(Buffer.from(await new Response(retained.body).arrayBuffer())).toEqual(bytes)
  }), 60000)
