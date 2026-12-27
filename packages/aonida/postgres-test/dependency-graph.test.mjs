import { appendFileSync } from 'node:fs'
import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, text, reference, array } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('cyclic graph pages authorize incoming and outgoing edges in batches', () => {
  const model = 'item'
  let restricted = false
  const items = Model({ name: model, localization: 'none',
    schema: { title: text({ required: false }), parent: reference(model, { required: false }), links: array({ required: false, fields: { target: reference(model, { required: false }) } }) },
    access: { read: () => restricted ? { title: { ne: 'Hidden' } } : true } })
  return customScenario([items], async ({ services: { api } }) => {
    const { id, version } = await api.create({ model, data: { title: 'Root' } })
    const links = []
    for (let i = 0; i < 30; i++) {
      const row = await api.create({ model, data: { title: i ? 'Item ' + i : 'Hidden', parent: id } })
      links.push({ target: row.id })
    }
    await api.update({ model, id, expectedVersion: version, data: { parent: id, links } })
    restricted = true
    for (const direction of ['outgoing', 'incoming']) {
      const entries = []
      for (const page of [1, 2]) {
        const spy = vi.spyOn(Client.prototype, 'query')
        try {
          const result = await api.inspectDependencies({ model, id, direction, stage: 'draft', page })
          expect(result.hasMore).toBe(page === 1)
          expect(result.entries).toHaveLength(page === 1 ? 25 : 5)
          entries.push(...result.entries)
          if (process.env.AONIDA_QUERY_REPORT) appendFileSync(process.env.AONIDA_QUERY_REPORT, JSON.stringify({ direction, page, statements: spy.mock.calls.length }) + "\n")
          expect(spy.mock.calls.length).toBeLessThan(25)
        } finally { spy.mockRestore() }
      }
      expect(JSON.stringify(entries)).not.toContain(links[0].target)
      expect(entries.some(edge => edge.id === id && edge.sourceId === id)).toBe(true)
      expect(new Set(entries.map(edge => direction === 'outgoing' ? edge.id : edge.sourceId)).size).toBe(30)
    }
  })
}, 60000)
