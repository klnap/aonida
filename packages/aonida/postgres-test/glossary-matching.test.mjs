import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { translationGlossary } from '../src/models/translation-glossary.js'
import { customScenario } from './testing/management.mjs'

const product = Model({ name: 'product', localization: 'field', schema: { title: text({ required: false, localized: true }), notes: text({ required: false, localized: true }) } })
test('a complete authorized catalog finds terms on page 80 and refreshes after edits', () =>
  customScenario([translationGlossary(), product], async ({ services: { api }, dashboard, sql, login, request, anonymous, deliveries, password }) => {
    const client = await dashboard()
    const { id } = await api.create({ model: 'product', locale: 'en', data: { title: 'The museum Collection', notes: 'Aonida' } })
    const insert = async (start, end) => sql`INSERT INTO translation_glossary(id,version,title,source_locale,created_at,updated_at)
      SELECT 'translation_glossary_'||lpad(n::text,26,'0'),1,CASE WHEN n=3999 THEN 'museum Collection' ELSE 'Other '||n END,
        'en',now(),now() FROM generate_series(${start}::int,${end}::int) n`
    const matches = () => client.glossaryMatches('product', id, 'en', 'pl')
    const measure = async size => {
      const spy = vi.spyOn(Client.prototype, 'query')
      try {
        const result = await matches()
        const count = spy.mock.calls.length
        expect(count).toBeLessThan(80)
        if (process.env.AONIDA_QUERY_REPORT) await (await import('node:fs/promises')).appendFile(process.env.AONIDA_QUERY_REPORT,
          JSON.stringify({ size, count, bytes: JSON.stringify(result).length }) + '\n')
        return result
      } finally { spy.mockRestore() }
    }
    await insert(1,1000)
    expect(await measure(1000)).toEqual({ results: [], truncated: false })
    await insert(1001,5000)
    const result = await measure(5000)
    expect(result.truncated).toBe(false)
    expect(result.results.map(item => item.title)).toEqual(['museum Collection'])
    const model = 'translationGlossary'
    const brand = await api.create({ model, locale: 'pl', data: { title: 'Aonida', sourceLocale: 'en', doNotTranslate: true, modelScope: 'product', fieldScope: 'notes' } })
    expect((await matches()).results.some(item => item.doNotTranslate)).toBe(true)
    const updated = await api.update({ model, id: brand.id, locale: 'pl', expectedVersion: brand.version, data: { fieldScope: 'title' } })
    expect((await matches()).results).toHaveLength(1)
    await api.delete({ model, id: brand.id, expectedVersion: updated.version })
    expect((await matches()).results).toHaveLength(1)
    await sql`UPDATE translation_glossary SET title='museum' WHERE id < 'translation_glossary_00000000000000000000000200'`
    const limited = await matches()
    expect(limited.truncated).toBe(true)
    expect(limited.results).toHaveLength(100)
    const email = 'reader@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Product reader',
      permissions: ['documents:read', 'model.product:read', 'field.product.title:read', 'field.product.notes:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Restricted', lastName: 'Reader' }, 201)
    const reader = await login(email, true)
    await expect(reader.glossaryMatches('product',id,'en','pl')).rejects.toMatchObject({ status: 403 })
  }), 60000)
