import { appendFileSync } from 'node:fs'
import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('a full release publishes 100 documents with all five selected translations', () => {
  const model = 'page'
  const page = Model({ name: model, localization: 'field', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: true, localized: true }), slug: text({ required: true }) } })
  return customScenario([page], async ({ services: { api, contentReleases }, owner, request }) => {
    const locales = ['en', 'pl', 'de', 'fr', 'es']
    for (const code of locales.slice(2)) await request('locales', 'POST', { code }, 201)
    const entries = []
    for (let start = 0; start < 100; start += 10) {
      const batch = await Promise.all(Array.from({ length: 10 }, async (_, offset) => {
        const index = start + offset
        const row = await api.create({ model, locale: 'en', data: { title: 'Page ' + index, slug: 'page-' + index } })
        let expectedVersion = row.version
        for (const locale of locales.slice(1)) {
          const variant = await api.createLocale({ model, id: row.id, locale, expectedVersion, data: { title: locale + index } })
          expectedVersion = variant.version
        }
        return { model, documentId: row.id, operation: 'publish', locales, expectedVersion, includeShared: true }
      }))
      entries.push(...batch)
    }
    const release = await contentReleases.create({ name: 'Maximum release', entries }, owner.id)
    const query = Client.prototype.query
    let statements = 0
    let locks = 0
    const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (...args) {
      statements++
      const sql = typeof args[0] === 'string' ? args[0] : args[0].text
      if (/\bfor (?:no key )?update\b|\bfor (?:key )?share\b|pg_advisory/i.test(sql)) locks++
      return query.apply(this, args)
    })
    try {
      const completed = await contentReleases.publish(release.id, release.version, owner.id)
      expect(completed.history[0].scopes).toHaveLength(600)
      if (process.env.AONIDA_QUERY_REPORT) appendFileSync(process.env.AONIDA_QUERY_REPORT,
        JSON.stringify({ documents: 100, pairs: 500, statements, locks }) + '\n')
    } finally { spy.mockRestore() }
    for (const locale of locales) expect(await api.count({ model, locale, stage: 'published' })).toBe(100)
  })
}, 300000)
