import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { iteratePages } from '@aonida/sdk'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { Model, reference, text } from '../src/models/declarations.js'
import { customScenario, scenario } from './testing/management.mjs'

const optional = { required: false }
const publicContent = { public: true }
const publicFilter = { ...publicContent, filter: ['equals'] }
const facet = Model({ name: 'facet', localization: 'none', content: publicContent,
  schema: { code: text({ content: publicFilter }) } })
const variant = Model({ name: 'variant', localization: 'none',
  access: { read: () => ({ code: { ne: 'hidden' } }) },
  content: publicContent,
  schema: { code: text({ content: publicFilter }), size: text({ ...optional, content: publicFilter }),
    facet: reference('facet', { ...optional, content: { ...publicContent, filter: ['equals', 'exists'] } }) } })
const many = reference('variant', { ...optional, many: true, content: { ...publicContent, filter: ['equals', 'exists'] } })
const model = 'exhibit'
const exhibit = Model({ name: model, localization: 'none', content: publicContent,
  schema: { title: text(), variants: many, alternatives: many } })

test('quantifies visible rows before pagination, including transaction-local changes', () =>
  scenario(async ({ services: { api, content }, sql, request, dashboard }) => {
    const material = await api.create({ model: 'facet', data: { code: 'material' } })
    const add = (code, size) => api.create({ model: 'variant', data: { code, size, facet: material.id } })
    const gold = await add('gold', 'S')
    const ring = await add('ring', 'M')
    const hidden = await add('hidden', 'L')
    const unknown = await add('gold', null)
    const rows = []
    for (const children of [[], [hidden], [gold, hidden], [gold, ring], [gold, unknown]]) {
      const title = String(rows.length)
      const row = await api.create({ model, data: { title, variants: children.map(child => child.id), alternatives: children.includes(ring) ? [] : [ring.id] } })
      rows.push({ row, visible: children.filter(child => child !== hidden) })
    }
    const some = inner => ({ variants: { some: inner } })
    const matching = some({ code: { eq: 'gold' } })
    const verify = async (where, matches) => {
      const expected = rows.filter(({ visible }) => matches(visible)).map(({ row }) => row.id)
      const input = { model, where, sort: 'title' }
      expect((await api.find(input)).results.map(doc => doc.id)).toEqual(expected)
      expect((await api.findOne(input))?.id).toBe(expected[0])
      expect(await api.count({ model, where })).toBe(expected.length)
      const ids = []
      for await (const doc of iteratePages(pagination => api.find({ ...input, pagination }), { mode: 'cursor', limit: 1 })) ids.push(doc.id)
      expect(ids).toEqual(expected)
    }
    await verify({ and: [matching, some({ id: { eq: ring.id } })] },
      items => items.includes(gold) && items.includes(ring))
    await verify(some({ and: [{ code: { eq: 'gold' } }, { size: { eq: 'M' } }] }),
      items => items.some(item => item.code === 'gold' && item.size === 'M'))
    await verify({ variants: { every: { size: { eq: 'S' } } } }, items => items.every(item => item.size === 'S'))
    await verify({ variants: { none: { not: { code: { eq: 'gold' } } } } }, items => items.every(item => item.code === 'gold'))
    // The row with both gold and ring in variants has no alternatives.
    const acrossRelations = operator => ({
      variants: { some: { code: { [operator]: 'gold' } } },
      alternatives: { some: { size: { [operator]: 'M' } } },
    })
    const expected = rows.filter(({ visible }) => visible.includes(gold) && !visible.includes(ring)).map(({ row }) => row.id)
    expect((await api.find({ model, where: acrossRelations('eq'), sort: 'title' })).results.map(doc => doc.id)).toEqual(expected)
    const published = await content.query({ operation: 'find', model, select: { id: true }, where: acrossRelations('equals') })
    expect(published.results.map(doc => doc.id).sort((a, b) => a.localeCompare(b))).toEqual([...expected].sort((a, b) => a.localeCompare(b)))
    await verify({ not: { not: some({ facet: { code: { eq: 'material' } } }) } }, items => items.length > 0)
    await verify({ alternatives: { some: { id: { eq: gold.id } } } }, () => false)
    const where = { not: { variants: { none: { code: { eq: 'gold' } } } } }
    const list = await request(`models/exhibit/documents?fields=title&where=${encodeURIComponent(JSON.stringify(where))}`)
    expect(list.results.map(row => row.title).sort()).toEqual(['2', '3', '4'])
    const exported = await (await dashboard()).exportContentTransfer(model, { scope: 'filtered', format: 'json', fields: ['title'], where })
    expect(exported.count).toBe(3)
    const root = rows[0].row
    const count = tx => tx.count({ model, where: { id: { eq: root.id }, ...matching } })
    await expect(api.transaction(async tx => {
      await tx.update({ model, id: root.id, expectedVersion: root.version, data: { variants: [gold.id] } })
      expect(await count(tx)).toBe(1)
      throw new Error('rollback reference')
    })).rejects.toThrow('rollback reference')
    expect(await count(api)).toBe(0)

    const profile = async variants => {
      await api.update({ model, id: root.id, atomic: true, data: { variants } })
      const spy = vi.spyOn(Client.prototype, 'query')
      try {
        expect(await count(api)).toBe(1)
        const statements = spy.mock.calls.map(([arg, values]) => typeof arg === 'string' ? { text: arg, values } : arg)
        const query = statements.find(item => item.text.includes('AS target_id') || item.text.includes('SELECT target_id FROM'))
        expect(query).toBeDefined()
        const plan = await sql.unsafe('EXPLAIN (ANALYZE, FORMAT JSON) ' + query.text, query.values ?? [])
        expect(plan[0]['QUERY PLAN'][0].Plan).toBeDefined()
        if (process.env.AONIDA_QUERY_REPORT) {
          const { appendFile } = await import('node:fs/promises')
          await appendFile(process.env.AONIDA_QUERY_REPORT, JSON.stringify({ fanout: variants.length, statements: statements.length, plan }) + '\n')
        }
        return statements.length
      } finally { spy.mockRestore() }
    }
    const baseline = await profile([gold.id])
    const extra = []
    for (let n = 0; n < 16; n++) extra.push((await add(`other${n}`, 'M')).id)
    expect(await profile([gold.id, ...extra])).toBe(baseline)
  }, [importExportModule], undefined, undefined, undefined, { models: [facet, variant, exhibit], contentAPI: { cursorSecret: crypto.randomUUID() } }), 60000)

test('localized references and their targets use the requested stage and locale', () => {
  const lifecycle = { drafts: true, revisions: true }
  const label = Model({ name: 'label', localization: 'field', lifecycle, schema: { name: text({ localized: true }) } })
  const page = Model({ name: 'page', localization: 'field', lifecycle, schema: {
    labels: reference('label', { many: true, localized: true, required: false }),
  } })
  return customScenario([label, page], async ({ services: { api } }) => {
    const create = async (model, pl, en) => {
      const first = await api.create({ model, locale: 'pl', data: pl })
      const key = { model, id: first.id }
      const second = await api.createLocale({ ...key, locale: 'en', data: en, expectedVersion: first.version })
      const live = await api.publish({ ...key, locale: 'pl', includeShared: true, expectedVersion: second.version })
      return api.publish({ ...key, locale: 'en', expectedVersion: live.version })
    }
    const target = await create('label', { name: 'PL' }, { name: 'EN' })
    const root = await create('page', { labels: [target.id] }, { labels: [target.id] })
    await api.update({ model: 'label', id: target.id, locale: 'pl', expectedVersion: target.version, data: { name: 'Draft' } })
    await api.update({ model: 'page', id: root.id, locale: 'en', expectedVersion: root.version, data: { labels: [] } })
    const count = (locale, stage, name) => api.count({ model: 'page', locale, stage, where: { labels: { some: { name: { eq: name } } } } })
    expect(await count('pl', 'draft', 'Draft')).toBe(1)
    expect(await count('pl', 'published', 'Draft')).toBe(0)
    expect(await count('pl', 'published', 'PL')).toBe(1)
    expect(await count('en', 'published', 'EN')).toBe(1)
    expect(await count('en', 'draft', 'EN')).toBe(0)
    const missing = await api.create({ model: 'label', locale: 'pl', data: { name: 'Only PL' } })
    await api.update({ model: 'page', id: root.id, locale: 'en', atomic: true, data: { labels: [missing.id] } })
    expect(await count('en', 'draft', 'Only PL')).toBe(0)
    expect(await api.count({ model: 'page', locale: 'en', where: { labels: { none: { id: { eq: missing.id } } } } })).toBe(1)
  })
}, 60000)
