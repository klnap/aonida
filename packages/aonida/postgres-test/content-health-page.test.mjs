import { appendFileSync } from 'node:fs'
import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, text, reference } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const lifecycle = { drafts: true, revisions: true }
const model = 'dispatch'
const story = Model({ name: model, lifecycle, localization: 'field',
  schema: { title: text({ localized: true, required: true }), subtitle: text({ required: false, localized: true }), sku: text({ required: false }), source: reference('writer', { required: false }) } })
const writer = Model({ name: 'writer', lifecycle, localization: 'none', schema: { title: text({ required: false }) } })

test('bounded health pages separate localization, references and validation, with fresh results after correction', () =>
  customScenario([story, writer], async ({ services: { api }, dashboard, request, anonymous, login, deliveries, password }) => {
    const client = await dashboard()
    const source = await api.create({ model: 'writer', data: { title: 'Unpublished' } })
    const { id, version } = await api.create({ model, locale: 'pl', data: { title: 'Opis', source: source.id } })
    const read = async (label, options = {}) => {
      const spy = vi.spyOn(Client.prototype, 'query')
      try {
        const response = await client.contentHealth({ model, locale: 'en', stage: 'draft', pagination: { page: 1, total: true }, ...options })
        if (process.env.AONIDA_QUERY_REPORT) appendFileSync(process.env.AONIDA_QUERY_REPORT, JSON.stringify({ label, statements: spy.mock.calls.length }) + '\n')
        return response
      } finally { spy.mockRestore() }
    }
    const first = await read('one')
    expect(first.results[0].issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['TRANSLATION_MISSING','REFERENCE_NOT_PUBLISHED']))
    const target = await api.createLocale({ model, id, locale: 'en', expectedVersion: version, data: { title: 'Description' } })
    const baseline = (await api.getLocalization({ model, id })).locales.find(item => item.locale === 'en').reviews.title.baseline
    await api.reviewTranslation({ model, id, locale: 'en', field: 'title', expectedVersion: target.version, baseline })
    await api.publish({ model: 'writer', id: source.id, expectedVersion: source.version, includeShared: true })
    expect((await read('corrected')).results).toEqual([])
    await api.update({ model, id, locale: 'pl', expectedVersion: target.version, data: { title: 'Nowy opis' } })
    expect((await read('outdated', { category: 'localization' })).results[0].issues[0].ruleId).toBe('health.outdated')
    for (let i = 0; i < 10; i++) await api.create({ model, locale: 'en', data: { subtitle: 'Draft', source: source.id } })
    const page = await read('page', { category: 'validation' })
    expect(page.pagination.total.items).toBe(11)
    expect(page.results.some(row => row.issues.some(issue => issue.code === 'REQUIRED_FIELD'))).toBe(true)
    expect((await read('second', { pagination: { page: 2, limit: 10, total: true } })).evaluated).toBe(1)
    const email = 'reader@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Partial', permissions: ['documents:read', 'model.dispatch:read', 'field.dispatch.title:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Restricted', lastName: 'Reader' }, 201)
    const reader = await login(email, true)
    await expect(reader.contentHealth({ model, locale: 'en', stage: 'draft', pagination: { page: 1, total: true } })).rejects.toMatchObject({ status: 403 })
  }, [], { sourceLocale: 'pl' }), 60000)

test('failed publication is actionable and removed from the current check after cancellation', () =>
  customScenario([story, writer], async ({ services: { api }, dashboard, sql }) => {
    const locale = 'en'
    const client = await dashboard()
    const { id, version } = await api.create({ model, locale, data: { title: 'Winter' } })
    const impact = await client.previewImpact({ model, id, locale, operation: 'publish', includeShared: true })
    const schedule = await client.createPublicationSchedule(model, id, {
      action: 'publish', locales: [locale], startsAt: new Date(Date.now() + 86400000).toISOString(),
      timeZone: 'UTC', expectedVersion: version, includeShared: true, impactTokens: [{ locale, token: impact.token }],
    })
    const check = () => client.contentHealth({ model, locale, stage: 'draft', category: 'publication', pagination: { page: 1, total: true } })
    await sql`UPDATE public.cms_publication_schedule SET status='failed' WHERE id=${schedule.id}`
    expect((await check()).results[0].issues[0].ruleId).toBe('health.failed')
    await sql`UPDATE public.cms_publication_schedule SET status='cancelled' WHERE id=${schedule.id}`
    expect((await check()).results).toEqual([])
  }), 30000)

test('private fields, rejected transactions and disabled publication stay outside diagnostics', () => {
  const page = Model({ name: 'notice', localization: 'none',
    schema: { title: text({ required: true }), privateNote: text({ required: false, sensitive: true }) } })
  return customScenario([page], async ({ services: { api }, dashboard }) => {
    const client = await dashboard()
    const model = 'notice'
    const { id, version } = await api.create({ model, data: { title: 'Ready', privateNote: 'Do not expose' } })
    await expect(api.transaction(async tx => {
      await tx.update({ model, id, expectedVersion: version, data: { title: 'Cancelled' } })
      throw new Error('Cancel edit')
    })).rejects.toThrow('Cancel edit')
    const result = await client.contentHealth({ model, stage: 'draft', pagination: { page: 1, total: true } })
    expect(result.evaluated).toBe(1)
    expect(result.results).toEqual([])
    expect(JSON.stringify(result)).not.toMatch(/Do not expose|privateNote|Cancelled/)
    expect((await api.findById({ model, id })).title).toBe('Ready')
  })
}, 30000)

test('legacy dangling references report a field without the missing identifier', () => {
  const source = { id: 'notice', localization: 'none', fields: [{ name: 'title', type: 'text' },
    { name: 'writer', type: 'relationship', relationTo: 'writer', weak: true, localized: false }] }
  const target = Model({ name: 'writer', localization: 'none', schema: { title: text({ required: false }) } })
  return customScenario([source, target], async ({ services: { api }, dashboard, sql }) => {
    const client = await dashboard()
    const { id } = await api.create({ model: 'writer', data: { title: 'Removed author' } })
    await api.create({ model: 'notice', data: { title: 'Article', writer: id } })
    await sql`DELETE FROM writer WHERE id=${id}`
    const result = await client.contentHealth({ model: 'notice', stage: 'draft', category: 'relationships', pagination: { page: 1, total: true } })
    expect(result.results[0].issues[0]).toMatchObject({ field: 'writer', code: 'REFERENCE_UNAVAILABLE' })
    expect(JSON.stringify(result)).not.toContain(id)
  })
}, 30000)
