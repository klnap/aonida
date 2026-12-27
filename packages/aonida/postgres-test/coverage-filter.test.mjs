import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'dispatch'
const story = Model({ name: model, lifecycle: { drafts: true, revisions: true }, localization: 'field',
  schema: { title: text({ localized: true, required: true }), subtitle: text({ required: false, localized: true }), sku: text({ required: false }) } })
const filter = (state, code = 'en') => ({ $translation: { eq: 'coverage:' + state + ':' + code } })
test('coverage participates in the authorized query before selection, count and pagination', () =>
  customScenario([story], async ({ services: { project, api }, dashboard, sql }) => {
    await project.registerLocale({ code: 'de', fallback: 'en' })
    const { id, version } = await api.create({ model, locale: 'pl', data: { title: 'Pierwszy', sku: 'ZZZ' } })
    const target = await api.createLocale({ model, id, locale: 'en', expectedVersion: version, data: { title: 'One' } })
    const initial = await api.getLocalization({ model, id })
    const token = initial.locales.find(item => item.locale === 'en').reviews.title.baseline
    await api.reviewTranslation({ model, id, locale: 'en', field: 'title', expectedVersion: target.version, baseline: token })
    const find = (where, page = 1, limit = 20) => api.find({ model, locale: 'en', stage: 'draft', sort: 'sku', where, pagination: { mode: 'page', page, limit, total: true } })
    const measure = async (label, run) => {
      const spy = vi.spyOn(Client.prototype, 'query')
      try {
        const result = await run()
        const statements = spy.mock.calls.map(([arg, values]) => typeof arg === 'string' ? { text: arg, values } : arg)
        if (process.env.AONIDA_QUERY_REPORT) {
          const fs = await import('node:fs/promises')
          const query = statements.find(item => item.text.includes('jsonb_array_elements_text') && item.text.includes('ORDER BY'))
          const plan = query && await sql.unsafe('EXPLAIN (FORMAT JSON) ' + query.text, query.values ?? [])
          await fs.appendFile(process.env.AONIDA_QUERY_REPORT, JSON.stringify({ label, queries: statements.length, plan }) + '\n')
        }
        expect(statements.length).toBeLessThan(110)
        return result
      } finally { spy.mockRestore() }
    }
    expect((await measure('one', () => find(filter('reviewed')))).results[0].id).toBe(id)
    await api.update({ model, id, locale: 'pl', expectedVersion: target.version, data: { title: 'Nowy' } })
    await sql`INSERT INTO dispatch(id,version,sku,created_at,updated_at)
      SELECT 'dispatch_'||lpad(n::text,26,'0'),1,lpad(n::text,4,'0'),now(),now() FROM generate_series(1,999) n`
    await sql`INSERT INTO dispatch_locales(id,parent_id,locale,title,created_at,updated_at)
      SELECT 'loc_'||lpad((n*2+k)::text,26,'0'),'dispatch_'||lpad(n::text,26,'0'),code,'Article '||n,now(),now()
      FROM generate_series(1,999) n CROSS JOIN (VALUES (0,'en'),(1,'pl')) x(k,code)`
    const ordinary = await measure('ordinary', () => find({}))
    expect(ordinary.pagination.total.items).toBe(1000)
    expect(ordinary.results.some(item => item.id === id)).toBe(false)
    const page = await measure('outdated', () => find(filter('outdated')))
    expect(page.results.map(item => item.id)).toEqual([id])
    expect(page.pagination.total.items).toBe(1)
    expect((await measure('deep', () => find(filter('complete'), 50))).results.at(-1).id).toBe(id)
    const combined = { and: [filter('pending'), filter('missing', 'de'), { sku: { eq: 'ZZZ' } }] }
    expect(await measure('count', () => api.count({ model, locale: 'en', where: combined }))).toBe(1)
    expect((await measure('multiple', () => find({ or: [combined, filter('pending', 'de')] }))).results[0].id).toBe(id)
    const client = await dashboard()
    const result = await client.listDocuments(model, { locale: 'en', view: 'selection', filterExpression: [
      { field: '$translation', operator: 'eq', value: 'coverage:outdated:en' },
    ] })
    expect(result.results.map(item => item.id)).toEqual([id])
    await expect(find(filter('pending', 'xx'))).rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
    await expect(api.find({ model, locale: 'en', stage: 'published', where: filter('complete') })).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
  }, [], { sourceLocale: 'pl' }), 60000)

test('partial fields, regional fallback and record rules never imply complete translations', () => {
  const restricted = Model({ name: 'regional', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false }) }, access: { read: () => ({ title: { eq: 'Visible' } }) } })
  return customScenario([story, restricted], async ({ services: { project, api }, request, anonymous, login, deliveries, password }) => {
    await project.registerLocale({ code: 'en-GB', fallback: 'en' })
    const { id, version } = await api.create({ model, locale: 'pl', data: { title: 'Tytuł', subtitle: 'Podtytuł' } })
    await api.createLocale({ model, id, locale: 'en', expectedVersion: version, data: { title: 'Title' } })
    expect(await api.count({ model, locale: 'pl', where: filter('partial') })).toBe(1)
    expect(await api.count({ model, locale: 'pl', where: filter('complete', 'en-GB') })).toBe(0)
    expect(await api.count({ model, locale: 'pl', where: filter('missing', 'en-GB') })).toBe(1)
    await expect(api.find({ model: 'regional', locale: 'en', where: filter('partial') })).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
    const email = 'reader@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Partial',
      permissions: ['documents:read', 'model.dispatch:read', 'field.dispatch.title:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Restricted', lastName: 'Reader' }, 201)
    const reader = await login(email, true)
    await expect(reader.listDocuments(model, { locale: 'en', filterExpression: [
      { field: '$translation', operator: 'eq', value: 'coverage:partial:en' },
    ] })).rejects.toMatchObject({ status: 403 })
  }, [], { sourceLocale: 'pl' })
}, 30000)
