import { expect, test } from 'vite-plus/test'
import { Model, media as mediaField, text } from '../src/models/declarations.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { scenario } from './testing/management.mjs'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test('replacement preserves ordered crops and isolates another owner with identical source bytes', async () => {
  const models = [
    Model({
      name: 'asset', localization: 'none', upload: { mimeTypes: ['image/png'] },
      schema: { title: text({ required: true }) },
    }),
    Model({
      name: 'story', localization: 'none',
      schema: { gallery: mediaField({ many: true, required: false }) },
    }),
  ]
  await scenario(async ({ services: { api, media } }) => {
    const upload = async title => {
      const { document } = await media.upload({
        model: 'asset', filename: `${title}.png`, contentType: 'image/png',
        body: new Blob([png]).stream(), data: { title },
      })
      return { model: 'asset', id: document.id }
    }
    const first = await upload('first')
    const second = await upload('second')
    expect(second.id).not.toBe(first.id)
    const item = (asset, caption, x) => ({
      asset: {
        model: asset.model, assetId: asset.id, caption, alt: `${caption} portrait`,
        framing: { crop: { x, y: 0, width: 0.5, height: 1 }, focalPoint: { x: x + 0.25, y: 0.5 } },
      },
    })
    const create = async gallery => {
      const owner = await api.create({ model: 'story', data: { gallery } })
      expect(owner.gallery).toMatchObject(gallery)
      return owner
    }
    const story = await create([item(first, 'Left', 0), item(first, 'Right', 0.5)])
    const other = await create([item(second, 'Other', 0.5)])
    const original = await media.inspect(first)
    const untouched = await media.inspect(second)
    const report = () => media.reconcile({ dryRun: true, compareBytes: true })
    const duplicates = (await report()).duplicates
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]).toEqual(expect.arrayContaining([expect.objectContaining(first), expect.objectContaining(second)]))
    expect((await report()).duplicates).toEqual(duplicates)

    const next = Buffer.concat([png, Buffer.from('new source')])
    await media.replace({
      ...first, expectedSourceVersion: original.sourceVersion,
      file: new File([next], 'new.png', { type: 'image/png' }),
    })
    const read = async asset => Buffer.from(await new Response((await media.get(asset)).body).arrayBuffer())
    expect(await read(first)).toEqual(next)
    expect(await read(second)).toEqual(png)
    expect((await media.inspect(second)).sourceVersion).toBe(untouched.sourceVersion)
    for (const [asset, owner] of [[first, story], [second, other]]) {
      const current = await api.findById({ model: 'story', id: owner.id })
      expect(current.gallery).toEqual(owner.gallery)
      const usage = await media.usage(asset)
      expect(usage.total).toBe(owner.gallery.length)
      expect(usage.docs.map(row => [row.id, row.path]).sort()).toEqual(
        owner.gallery.map(row => [owner.id, `gallery[${row.id}].asset`]).sort(),
      )
    }
  }, [], undefined, undefined, { storage: { default: fakeStorage().adapter } }, { models })
}, 60000)

test('campaign publication rejects a replaced source while retaining the selected media identity', async () => {
  const models = [
    Model({ name: 'asset', localization: 'none', upload: { mimeTypes: ['image/png'] }, schema: { title: text({ required: true }) } }),
    Model({ name: 'story', localization: 'none', lifecycle: { drafts: true, revisions: true },
      schema: { title: text({ required: true }), hero: mediaField({ required: false }) } }),
  ]
  await scenario(async ({ services: { api, media, contentReleases }, owner }) => {
    const { document } = await media.upload({ model: 'asset', filename: 'cover.png', contentType: 'image/png',
      body: new Blob([png]).stream(), data: { title: 'Cover' } })
    const asset = { model: 'asset', id: document.id }
    const original = await media.inspect(asset)
    const draft = await api.create({ model: 'story', data: { title: 'Live' } })
    const key = { model: 'story', id: draft.id }
    await api.publish({ ...key, expectedVersion: draft.version, includeShared: true })
    const release = await contentReleases.create({ name: 'Cover', entries: [] }, owner.id)
    const member = await contentReleases.campaign(release.id, { action: 'add', expectedVersion: release.version,
      model: key.model, documentId: key.id, scope: 'document', from: { kind: 'published' } }, owner.id)
    const chosen = await contentReleases.campaign(release.id, { action: 'patch', memberId: member.member.id,
      expectedMemberVersion: member.member.version, patch: { title: 'Future', hero: { model: asset.model, assetId: asset.id, alt: 'Cover' } } }, owner.id)
    expect(chosen.member.snapshot.mediaSources).toEqual([{ ...asset, sourceVersion: original.sourceVersion }])
    await api.update({ ...asset, expectedVersion: document.version, data: { title: 'Unrelated title' } })
    const review = () => contentReleases.review(release.id, chosen.releaseVersion, owner.id)
    const preview = () => api.findById({ ...key, perspective: { layers: [{ release: release.id, version: chosen.releaseVersion }] },
      context: { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } } })
    expect(await preview()).toMatchObject({ title: 'Future', hero: { assetId: asset.id } })
    expect((await review()).ready).toBe(true)
    await media.replace({ ...asset, expectedSourceVersion: original.sourceVersion,
      file: new File([png, 'replacement'], 'new.png', { type: 'image/png' }) })
    await expect(preview()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect((await review()).ready).toBe(false)
    await expect(contentReleases.campaign(release.id, { action: 'patch', memberId: chosen.member.id,
      expectedMemberVersion: chosen.member.version, patch: { title: 'Keep pin' } }, owner.id))
      .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(contentReleases.publish(release.id, chosen.releaseVersion, owner.id)).rejects.toThrow()
    expect(await api.findById({ ...key, stage: 'published' })).toMatchObject({ title: 'Live' })
  }, [], undefined, undefined, { storage: { default: fakeStorage().adapter } }, { models })
}, 60000)
