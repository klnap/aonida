import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'

const model = 'frontpage',
  path = 'models/' + model + '/singleton'
const frontpage = Model({
  singleton: true,
  name: model,
  lifecycle: { drafts: true, revisions: true },
  localization: 'field',
  schema: {
    brand: text({ required: false }),
    headline: text({ localized: true, required: true }),
  },
})
const page = (run) => customScenario([frontpage], run)

test(
  'a singleton created outside the default locale stays addressable without fabricating a default translation',
  () =>
    page(async ({ dashboard, services }) => {
      const client = await dashboard()
      expect((await services.project.get()).defaultLocale).toBe('pl')
      expect((await client.getSingleton(model, 'en')).document).toBeNull()
      const { document } = await client.createSingleton(model, {
        locale: 'en',
        data: { brand: 'Museum', headline: 'Exhibitions' },
      })
      const { id, version } = document
      expect(await services.api.getSingletonIdentity({ model })).toMatchObject({ id, version })
      expect((await client.getSingleton(model, 'en')).document).toMatchObject({
        id,
        headline: 'Exhibitions',
      })
      const missing = await client.getSingleton(model, 'pl')
      expect(missing.document).toBeNull()
      expect(missing.translations.map((t) => t.locale)).toEqual(['en'])
      expect(
        (await client.getSingleton(model, undefined, undefined, 'draft', true)).workspace.id,
      ).toBe(id)
      await expect(
        client.createSingleton(model, { locale: 'en', data: { headline: 'Overwrite' } }),
      ).rejects.toMatchObject({ status: 409 })
      await client.publishAll(model, id, version, true)
      expect(
        (await client.getSingleton(model, 'en', undefined, 'published')).document,
      ).toMatchObject({ id, headline: 'Exhibitions' })
      expect((await client.getSingleton(model, 'pl', undefined, 'published')).document).toBeNull()
    }),
  30000,
)

test(
  'localized singleton writes cannot smuggle shared fields or change versions on rejection',
  () =>
    page(async ({ request, dashboard, services }) => {
      const client = await dashboard()
      const { document } = await client.createSingleton(model, {
        locale: 'en',
        data: { brand: 'Museum', headline: 'Today' },
      })
      const body = {
        expectedVersion: document.version,
        locale: 'en',
        scope: 'localized',
        data: { brand: 'Other', headline: 'Tomorrow' },
      }
      await request(path, 'PUT', body, 400)
      expect((await client.getSingleton(model, 'en')).document).toMatchObject({
        brand: 'Museum',
        headline: 'Today',
        version: document.version,
      })
      await request(path, 'PUT', { ...body, data: { headline: 'Tomorrow' } })
      await request(path, 'PUT', { ...body, data: { headline: 'Stale' } }, 409)
      const latest = (await request(path + '?locale=en')).document
      expect(latest).toMatchObject({
        brand: 'Museum',
        headline: 'Tomorrow',
        version: document.version + 1,
      })
      await request(
        path,
        'PUT',
        { scope: 'shared', expectedVersion: latest.version, data: { headline: 'Invalid' } },
        400,
      )
      await request(path, 'PUT', {
        scope: 'shared',
        expectedVersion: latest.version,
        data: { brand: 'Gallery' },
      })
      const key = { model, id: document.id }
      const history = await services.api.findRevisions(key)
      expect(history.results.every(item => item.locale === 'en')).toBe(true)
      expect(await services.api.findRevision({ ...key, revisionId: history.results[0].id }))
        .toMatchObject({ snapshot: { brand: 'Gallery', headline: 'Tomorrow' } })
      expect((await client.getSingleton(model, 'en')).document).toMatchObject({
        brand: 'Gallery',
        headline: 'Tomorrow',
      })
    }),
  30000,
)

test(
  'a rejected first scoped write leaves no parent or revision',
  () =>
    page(async ({ request, services }) => {
      await request(
        path,
        'PUT',
        { scope: 'localized', locale: 'en', data: { brand: 'Unwanted' } },
        400,
      )
      // A caller bypassing HTTP must not implicitly choose the default locale for a scoped write.
      for (const input of [
        { scope: 'localized', data: { headline: 'Unspecified' } },
        { scope: 'shared', locale: 'en', data: { brand: 'Wrong scope' } },
      ]) {
        await expect(services.api.update({ model, ...input })).rejects.toMatchObject({
          code: 'INVALID_LOCALIZATION',
        })
      }
      expect(await services.api.getSingletonIdentity({ model })).toBeNull()
      await request(path, 'PUT', { locale: 'en', data: { brand: 'Gallery', headline: 'First' } })
      const doc = await services.api.get({ model, locale: 'en' })
      expect(doc.version).toBe(1)
      await expect(
        services.api.delete({ model, id: doc.id, expectedVersion: doc.version }),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect((await services.api.get({ model, locale: 'en' })).id).toBe(doc.id)
    }),
  30000,
)

test(
  'concurrent first writes create exactly one singleton and never overwrite its winner',
  async () => {
    // Both independent transactions must observe absence before either can insert.
    let waiting = 0
    let release
    const both = new Promise((resolve) => { release = resolve })
    const barrier = async () => {
      if (++waiting === 2) release()
      await both
      return true
    }
    const { z } = await import('zod')
    await customScenario([{ ...frontpage, validate: z.object({ brand: z.string() }).refine(barrier) }], async ({ services }) => {
      expect(await services.api.get({ model, locale: 'en' })).toBeNull()
      const writes = await Promise.allSettled([
        services.api.update({ model, locale: 'en', data: { brand: 'Gallery', headline: 'First' } }),
        services.api.update({ model, locale: 'en', data: { brand: 'Museum', headline: 'Second' } }),
      ])
      const accepted = writes.filter((write) => write.status === 'fulfilled')
      const rejected = writes.filter((write) => write.status === 'rejected')
      expect(accepted).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(rejected[0].reason).toMatchObject({ code: 'SINGLETON_CONFLICT' })

      const winner = accepted[0].value
      expect(await services.api.getSingletonIdentity({ model })).toMatchObject({
        id: winner.id,
        version: 1,
      })
      expect(await services.api.get({ model, locale: 'en' })).toMatchObject({
        id: winner.id,
        brand: winner.brand,
        headline: winner.headline,
        version: 1,
      })
    })
  },
  30000,
)

test(
  'shared-only creation keeps an addressable workspace and records no invented translation',
  () =>
    page(async ({ dashboard, services, request }) => {
      const client = await dashboard()
      await request(path, 'PUT', { scope: 'shared', data: { brand: 'Museum' } })
      const identity = await services.api.getSingletonIdentity({ model })
      expect(identity).toMatchObject({ version: 1 })
      expect((await client.getSingleton(model, 'en')).document).toBeNull()
      const { workspace } = await client.getSingleton(model, undefined, undefined, 'draft', true)
      expect(workspace.shared).toMatchObject({ brand: 'Museum' })
      expect(workspace.locales.every((item) => item.values === null)).toBe(true)
      expect((await services.api.findRevisions({ model, id: identity.id })).results).toEqual([])
      const added = await client.createLocale(model, identity.id, {
        expectedVersion: 1,
        locale: 'en',
        data: { headline: 'Opening' },
      })
      expect(added.document).toMatchObject({ brand: 'Museum', headline: 'Opening', version: 2 })
      const key = { model, id: identity.id }
      const history = await services.api.findRevisions(key)
      expect(history.results).toMatchObject([{ locale: 'en', version: 2 }])
      expect(await services.api.findRevision({ ...key, revisionId: history.results[0].id }))
        .toMatchObject({ snapshot: { brand: 'Museum', headline: 'Opening' } })
    }),
  30000,
)

test(
  'a hook failure rolls back the singleton parent, complete revision snapshots and subsequent edits',
  () =>
    customScenario(
      [frontpage],
      async ({ services }) => {
        const { api } = services
        const write = (headline, expectedVersion) =>
          api.update({ model, locale: 'en', data: { brand: 'City', headline }, expectedVersion })
        await expect(write('reject')).rejects.toThrow('Rejected by module')
        expect(await api.getSingletonIdentity({ model })).toBeNull()
        const original = await write('First')
        await expect(write('reject', original.version)).rejects.toThrow('Rejected by module')
        expect(await api.get({ model, locale: 'en' })).toMatchObject({
          id: original.id,
          headline: 'First',
          version: 1,
        })
        const edits = await Promise.allSettled([write('Left', 1), write('Right', 1)])
        const rejected = edits.filter((x) => x.status === 'rejected')
        expect(rejected).toHaveLength(1)
        // The loser can hit the reference lock before it reaches the version check.
        expect(['CONCURRENCY_CONFLICT', 'REFERENCE_BUSY']).toContain(rejected[0].reason.code)
        await expect(write('Stale retry', 1)).rejects.toMatchObject({
          code: 'CONCURRENCY_CONFLICT',
        })
        const winner = edits.find((x) => x.status === 'fulfilled').value
        expect(await api.get({ model, locale: 'en' })).toMatchObject({
          headline: winner.headline,
          version: 2,
        })
        const history = await api.findRevisions({
          model,
          id: original.id,
          locale: 'en',
        })
        expect(history.results.map((r) => r.version)).toEqual([2, 1])
      },
      [
        {
          name: 'guard',
          hooks: [{ model, afterCreate: rejectBlocked, afterUpdate: rejectBlocked }],
        },
      ],
    ),
  30000,
)
function rejectBlocked({ data }) {
  if (data.headline === 'reject') throw Error('Rejected by module')
}

test(
  'the existence of a singleton with a record policy is disclosed only through a readable translation',
  () =>
    customScenario(
      [{ ...frontpage, access: { read: { brand: { eq: 'Visible' } } } }],
      async ({ services }) => {
        const { api } = services
        const write = (brand, expectedVersion) =>
          api.update({ model, locale: 'en', data: { headline: 'Opening', brand }, expectedVersion })
        const first = await write('Hidden')
        expect(await api.getSingletonIdentity({ model })).toBeNull()
        expect(await api.get({ model, locale: 'en' })).toBeNull()
        const next = await write('Visible', first.version)
        expect(await api.getSingletonIdentity({ model })).toEqual({
          id: first.id,
          version: next.version,
        })
        expect(await api.get({ model, locale: 'pl' })).toBeNull()
      },
    ),
  30000,
)

test(
  'nonlocalized singleton saves require the original version and keep the published snapshot isolated',
  () =>
    customScenario(
      [
        Model({
          singleton: true,
          name: 'branding',
          lifecycle: { drafts: true, revisions: true },
          schema: { name: text({ required: true }) },
        }),
      ],
      async ({ dashboard, services, request }) => {
        const client = await dashboard()
        const model = 'branding'
        expect(await client.getSingleton(model)).toEqual({ document: null, translations: [] })
        const { document } = await client.createSingleton(model, { data: { name: 'First' } })
        await client.publishAll(model, document.id, document.version, true)
        const current = (await client.getSingleton(model)).document
        const updated = await services.api.update({
          model,
          expectedVersion: current.version,
          data: { name: 'Second' },
        })
        expect(updated.id).toBe(document.id)
        expect((await client.getSingleton(model)).document.name).toBe('Second')
        expect(
          (await client.getSingleton(model, undefined, undefined, 'published')).document.name,
        ).toBe('First')
        await request(
          'models/branding/singleton',
          'PUT',
          { scope: 'shared', expectedVersion: updated.version, data: { name: 'Invalid' } },
          400,
        )
        expect((await services.api.get({ model })).version).toBe(updated.version)
      },
    ),
  30000,
)

test(
  'scoped collection edits and autosaves require an explicit locale and leave the default draft intact',
  () =>
    customScenario(
      [
        Model({
          name: 'bulletin',
          lifecycle: { drafts: true, revisions: true },
          localization: 'field',
          schema: { headline: text({ required: false, localized: true }) },
        }),
      ],
      async ({ services: { api } }) => {
        const model = 'bulletin'
        const { id, version } = await api.create({
          model,
          locale: 'pl',
          data: { headline: 'Pierwszy' },
        })
        for (const mode of ['draft', 'autosave']) {
          await expect(
            api.update({
              model,
              id,
              mode,
              scope: 'localized',
              expectedVersion: version,
              data: { headline: 'Unspecified' },
            }),
          ).rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
        }
        expect(await api.findById({ model, id, locale: 'pl', stage: 'draft' })).toMatchObject({
          version,
          headline: 'Pierwszy',
        })
        expect(
          await api.update({ model, id, expectedVersion: version, data: { headline: 'Drugi' } }),
        ).toMatchObject({ locale: 'pl', headline: 'Drugi', version: version + 1 })
      },
    ),
  30000,
)

test('conditional singleton saves bind the authorized draft and never create on stale evidence', async () => {
  await page(async ({ request, anonymous, services }) => {
    const body = { locale: 'en', data: { headline: 'Original' } }
    const save = (client, condition, input = body) =>
      client(path, 'PUT', input, 'raw', { 'If-Match': condition })
    const read = () => request(path + '?locale=en&stage=draft', 'GET', undefined, 'raw')
    expect((await save(anonymous, '*')).status).toBe(401)
    expect((await save(request, '*')).status).toBe(412)
    await request(path, 'PUT', { ...body, expectedVersion: 1 }, 409)
    expect(await services.api.get({ model, locale: 'en' })).toBeNull()
    await request(path, 'PUT', body)
    const draft = await read()
    expect(draft.headers.get('cache-control')).toContain('no-store')
    const tag = draft.headers.get('etag')
    expect(tag).toMatch(/^"document-/)
    expect((await save(request, 'W/' + tag)).status).toBe(412)
    expect((await save(request, tag, { ...body, expectedVersion: 2 })).status).toBe(412)
    const update = (headline) => save(request, tag, { locale: 'en', data: { headline } })
    const results = await Promise.all([update('First'), update('Second')])
    expect(results.filter((result) => result.status === 200)).toHaveLength(1)
    const conflict = results.find((result) => result.status !== 200)
    if (conflict.status === 409) expect((await conflict.json()).error.code).toBe('REFERENCE_BUSY')
    else expect(conflict.status).toBe(412)
    expect((await update('Stale')).status).toBe(412)
    const latest = await read()
    expect(latest.headers.get('etag')).not.toBe(tag)
    expect((await latest.json()).document.version).toBe(2)
  })
}, 30000)
