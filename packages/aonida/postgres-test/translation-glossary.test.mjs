import { expect, test } from 'vite-plus/test'
import { translationGlossary } from '../src/models/translation-glossary.js'
import { customScenario } from './testing/management.mjs'

test('editorial glossary uses native model grants, locale rows, updates and page windows', () =>
  customScenario([translationGlossary()], async ({ services, dashboard, login, request, anonymous, deliveries, password }) => {
    const model = 'translationGlossary'
    const { api } = services
    const client = await dashboard()
    const definition = (await client.getBootstrap()).models.find(item => item.id === model)
    expect(definition.contentPublic).toBeFalsy()
    const { id, version } = await api.create({ model, locale: 'pl', data: {
      title: 'Collection', sourceLocale: 'en', preferred: 'Kolekcja', alternatives: 'Zbiór', discouraged: 'Grupa',
    } })
    await api.create({ model, locale: 'en', data: { title: 'Aonida', sourceLocale: 'en', doNotTranslate: true } })
    const page = (limit = 50) => client.listDocuments(model, { locale: 'pl', allLocales: true,
      pagination: { mode: 'page', page: 1, limit, total: false },
      filterExpression: [{ field: 'sourceLocale', operator: 'eq', value: 'en' }] })
    expect((await page(1)).pagination.nav.has.next).toBe(true)
    const result = await page()
    expect(result.results.find(item => item.id === id)).toMatchObject({ preferred: 'Kolekcja', alternatives: 'Zbiór' })
    expect(result.results.find(item => item.doNotTranslate)).toMatchObject({ title: 'Aonida' })
    const updated = await api.update({ model, id, expectedVersion: version, locale: 'pl', data: { preferred: 'Zbiór' } })
    expect((await page()).results.find(item => item.id === id).preferred).toBe('Zbiór')
    const email = 'reader@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Reader', permissions: ['documents:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Restricted', lastName: 'Reader' }, 201)
    const reader = await login(email, true)
    expect((await reader.getBootstrap()).models.some(item => item.id === model)).toBe(false)
    await expect(reader.listDocuments(model, { locale: 'pl' })).rejects.toMatchObject({ status: 403 })
    await expect(client.listDocuments(model, { locale: 'unknown' })).rejects.toMatchObject({ status: 400 })
    await api.delete({ model, id, expectedVersion: updated.version })
    expect((await page()).results).toHaveLength(1)
  }), 30000)
