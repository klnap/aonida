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
