import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const path = 'models/categories/locales'
const all = { mode: 'all' }
const selected = (...locales) => ({ mode: 'selected', locales })
test(
  'locale metadata patches preserve omitted values and a default must be replaced before deletion',
  () =>
    scenario(async ({ request }) => {
      const { defaultLocale, locales } = await request('locales')
      const input = { code: 'ar-EG', direction: 'rtl', label: 'Arabic', flag: 'EG' }
      expect((await request('locales', 'POST', input, 201)).locale).toEqual(input)
      expect((await request('locales', 'POST', { code: 'ar-EG' }, 409)).error.code).toBe(
        'DUPLICATE_LOCALE',
      )
      const changed = { code: input.code, label: 'Egyptian Arabic', direction: 'rtl' }
      for (let i = 0; i < 2; i++)
        expect(
          (await request('locales/ar-EG', 'PUT', { label: changed.label, flag: null })).locale,
        ).toEqual(changed)
      expect(
        (await request('default-locale', 'PUT', { code: input.code })).project.defaultLocale,
      ).toBe(input.code)
      expect((await request('locales/ar-EG', 'DELETE', undefined, 409)).error.code).toBe(
        'DEFAULT_LOCALE_REQUIRED',
      )
      expect(await request('locales')).toMatchObject({
        defaultLocale: input.code,
        locales: expect.arrayContaining([changed]),
      })
      await request('default-locale', 'PUT', { code: defaultLocale })
      expect((await request('locales/ar-EG', 'DELETE')).deleted).toBe(input.code)
      expect((await request('locales/ar-EG', 'PUT', { label: 'Gone' }, 404)).error.code).toBe(
        'OPERATION_NOT_FOUND',
      )
      expect(await request('locales')).toMatchObject({ defaultLocale, locales })
    }),
  30000,
)

test(
  'model locale policies reject stale edits and protect selected locales until reset',
  () =>
    scenario(async ({ request }) => {
      const initial = await request(path)
      expect(initial.policy).toEqual(all)
      await request('locales', 'POST', { code: 'fr' }, 201)
      const policy = selected('fr')
      const chosen = await request(path, 'PUT', { policy, expectedPolicy: all })
      expect(chosen).toMatchObject({ policy, effectiveLocales: ['fr'] })
      for (const method of ['PUT', 'DELETE']) {
        const body =
          method === 'PUT'
            ? { policy: selected('pl'), expectedPolicy: all }
            : { expectedPolicy: all }
        expect((await request(path, method, body, 409)).error.code).toBe('CONCURRENCY_CONFLICT')
      }
      expect((await request('locales/fr', 'DELETE', undefined, 409)).error.code).toBe(
        'LOCALE_IN_USE',
      )
      expect(await request(path)).toEqual(chosen)
      expect((await request(path, 'DELETE', { expectedPolicy: policy })).policy).toEqual(all)
      await request('locales/fr', 'DELETE')
      expect(await request(path)).toEqual(initial)
    }),
  30000,
)

test(
  'an existing localized draft prevents policy narrowing and remains editable after rollback',
  () =>
    scenario(async ({ request, services: { api } }) => {
      const initial = await request(path)
      const model = 'categories',
        locale = 'en'
      const draft = await api.create({
        model,
        locale,
        data: { name: 'First', identifier: 'first', slug: 'first' },
      })
      expect(
        (await request(path, 'PUT', { policy: selected('pl'), expectedPolicy: all }, 409)).error
          .code,
      ).toBe('LOCALE_IN_USE')
      expect(await request(path)).toEqual(initial)
      const updated = await api.update({
        model,
        locale,
        id: draft.id,
        expectedVersion: draft.version,
        data: { name: 'Second' },
      })
      expect(updated).toMatchObject({ name: 'Second', slug: 'first', version: draft.version + 1 })
    }),
  30000,
)

test(
  'locale lookups normalize registered codes and never resolve unknown codes to the default',
  () =>
    scenario(async ({ request }) => {
      const locale = { code: 'fr-CA', label: 'French', direction: 'ltr' }
      await request('locales', 'POST', locale, 201)
      expect((await request('locales/fr-ca')).locale).toEqual(locale)
      await request('locales/fr', 'GET', undefined, 404)
      await request('locales/invalid_code', 'GET', undefined, 400)
      await request('locales/fr-CA', 'DELETE')
      await request('locales/fr-ca', 'GET', undefined, 404)
    }),
  30000,
)

test(
  'Management and Dashboard agree on translated drafts, conflicts and deletion retries',
  () =>
    scenario(async ({ request, services: { api } }) => {
      const model = 'categories'
      const { id, version } = await api.create({
        model,
        locale: 'en',
        data: { name: 'First', identifier: 'first', slug: 'first' },
      })
      const identity = { model, id }
      const variants = 'models/categories/documents/' + id + '/locales'
      const summaries = '/api/admin/models/categories/documents/' + id + '/translations'
      const languages = async () =>
        (await request(summaries)).translations.map((item) => item.locale).sort()
      expect(await languages()).toEqual(['en'])
      await request(summaries + '?stage=published', 'GET', undefined, 404)
      const input = {
        locale: 'pl',
        expectedVersion: version,
        data: { name: 'Pierwszy', slug: 'pierwszy' },
      }
      await request(variants, 'POST', { ...input, locale: 'fr' }, 400)
      expect(await languages()).toEqual(['en'])
      const { result } = await request(variants, 'POST', input, 201)
      expect(result).toMatchObject({ model, id, locale: 'pl', version: version + 1 })
      const localized = { ...identity, locale: 'pl' }
      expect(await api.findById(localized)).toMatchObject({ ...input.data, identifier: 'first' })
      expect(await languages()).toEqual(['en', 'pl'])
      await request(variants, 'POST', input, 409)
      await request(variants + '/pl', 'DELETE', { expectedVersion: version }, 409)
      expect(await languages()).toEqual(['en', 'pl'])
      const remove = (expectedVersion) => request(variants + '/pl', 'DELETE', { expectedVersion })
      expect(await remove(result.version)).toMatchObject({
        ...identity,
        locale: 'pl',
        deleted: true,
      })
      expect(await languages()).toEqual(['en'])
      expect(await api.findById(localized)).toBeNull()
      const remaining = await api.findById({ ...identity, locale: 'en' })
      expect(remaining).toMatchObject({ name: 'First', version: version + 2 })
      expect((await remove(remaining.version)).deleted).toBe(false)
      expect(await api.findById({ ...identity, locale: 'en' })).toEqual(remaining)
    }),
  60000,
)

test(
  'published translations reject deletion until explicitly unpublished',
  () =>
    scenario(async ({ request, services: { api } }) => {
      const model = 'categories',
        locale = 'en'
      const draft = await api.create({
        model,
        locale,
        data: { name: 'First', identifier: 'first', slug: 'first' },
      })
      const identity = { model, locale, id: draft.id }
      const live = await api.publish({
        ...identity,
        expectedVersion: draft.version,
        confirmShared: true,
      })
      const path = 'models/categories/documents/' + draft.id + '/locales/en'
      const response = await request(path, 'DELETE', { expectedVersion: live.version }, 409)
      expect(response.error.code).toBe('RELATIONSHIP_CONFLICT')
      expect(await api.findById({ ...identity, stage: 'published' })).toMatchObject({
        name: 'First',
      })
      expect((await api.findById(identity)).version).toBe(live.version)
      await api.unpublish({ ...identity, expectedVersion: live.version })
      const { version } = await api.findById(identity)
      expect((await request(path, 'DELETE', { expectedVersion: version })).deleted).toBe(true)
      expect(await api.findById(identity)).toBeNull()
    }),
  60000,
)

test('configuration negotiates routing, preserves closed v1 JSON and reverses chains atomically', () =>
  scenario(async ({ request, services: { project } }) => {
    const headers = { accept: 'application/vnd.aonida.localization+json' }
    const plan = locales => request('configuration/plan', 'POST',
      { configuration: { version: 1, localization: { locales } } }, 200, headers).then(r => r.plan)
    const apply = async locales => request('configuration/apply', 'POST', { plan: await plan(locales) }, 200, headers)
    const initial = [{ code: 'fr-CA', fallback: 'fr', group: 'French' }, { code: 'fr', fallback: 'en' }]
    expect((await apply(initial)).result.status).toBe('applied')
    expect((await apply(initial)).result.status).toBe('no-op')
    expect((await request('locales/fr-CA')).locale).not.toHaveProperty('fallback')
    expect((await request('configuration')).configuration.localization.locales.find(l => l.code === 'fr')).not.toHaveProperty('fallback')
    const exported = await request('configuration', 'GET', undefined, 'raw', headers)
    expect(exported.headers.get('content-type')).toContain(headers.accept)
    expect((await exported.json()).configuration.localization.locales).toEqual(expect.arrayContaining(initial.map(l => expect.objectContaining(l))))
    const stale = await plan([{ code: 'fr', group: 'French' }])
    await request('locales/fr', 'PUT', { label: 'Updated' })
    await request('configuration/apply', 'POST', { plan: stale }, 409, headers)
    for (const fallback of ['fr', 'fr-CA', 'de']) {
      await expect(project.updateLocale({ code: 'fr', fallback })).rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
    }
    await request('locales/fr', 'DELETE', undefined, 409)
    await apply([{ code: 'fr', fallback: 'fr-CA' }, { code: 'fr-CA', fallback: null, group: null }])
    const registry = (await project.get()).locales
    expect(registry.find(l => l.code === 'fr')).toMatchObject({ label: 'Updated', fallback: 'fr-CA' })
    expect(registry.find(l => l.code === 'fr-CA')).not.toHaveProperty('group')
    expect(registry.find(l => l.code === 'fr-CA')).not.toHaveProperty('fallback')
  }), 30000)
