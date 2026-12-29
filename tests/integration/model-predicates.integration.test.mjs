import { expect, test } from 'vite-plus/test'
import { whereFor } from '../../packages/aonida/src/application/document-api.js'
import { Model, boolean, number, text } from '../../packages/aonida/src/models/declarations.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { compilePostgresSchema, diffSchema, migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

function withModel(definition, run) {
  return withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const config = { models: [definition] }
    const plan = await diffSchema({ url, schema: compilePostgresSchema(compileAppSchema(config)) })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const host = await createAppHost({ ...config, database: { url, migrations: playgroundMigrations } }, { production: false })
    try {
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const origin = 'http://127.0.0.1:4178'
      const response = await host.authentication.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(credentials),
      }), '127.0.0.1')
      expect(response.status).toBe(200)
      const cookie = response.headers.getSetCookie().map(item => item.split(';', 1)[0]).join('; ')
      const auth = await host.app.auth.authenticate(new Request(origin, { headers: { cookie } }))
      expect(auth.status).toBe('ok')
      await run(host.app.api, auth.actor)
    } finally { await host.close() }
  })
}

const model = 'exhibit'
const exhibit = Model({ name: model, localization: 'none', schema: {
  title: text({ required: true }), weight: number({ required: false }), retired: boolean(),
} })

test('nested predicates agree for list and count and preserve SQL unknown under NOT', () =>
  withModel(exhibit, async (api, actor) => {
    const ids = []
    for (const [title, weight, retired] of [['A', 0, false], ['B', 5, true], ['C', 9, false], ['D', undefined, false]]) {
      const row = await api.create({ model, data: { title, ...(weight !== undefined && { weight }), retired } }, { actor })
      ids.push(row.id)
    }
    const rule = { and: [
      { or: [{ weight: { eq: 0 } }, { weight: { gte: 4, lte: 8 } }] },
      { not: { retired: { eq: true } } },
    ] }
    const q = whereFor()(model)
    const composed = q.and(q.or({ weight: { eq: 0 } }, { weight: { gte: 4, lte: 8 } }), q.not({ retired: { eq: true } }))
    expect(composed).toEqual(rule)
    for (const where of [composed, rule, JSON.parse(JSON.stringify(rule)), { ...rule.and[0], ...rule.and[1] }]) {
      const page = await api.find({ model, where, sort: 'title' }, { actor })
      expect(page.results.map(row => row.id)).toEqual([ids[0]])
      expect(await api.count({ model, where }, { actor })).toBe(1)
    }
    expect((await api.findOne({ model, where: composed }, { actor })).id).toBe(ids[0])
    const seen = []
    for await (const row of api.paginate({ model, where: composed, pagination: { mode: 'page', limit: 1 } }, { actor })) {
      seen.push(row.id)
    }
    expect(seen).toEqual([ids[0]])
    expect(await api.count({ model, where: { not: { weight: { eq: 0 } } } }, { actor })).toBe(2)
    expect(await api.count({ model, where: { weight: { isNull: true } } }, { actor })).toBe(1)
  }))

test('negating a mixed group retains missing translations selected by a shared field', () => {
  const name = 'localizedExhibit'
  const localized = Model({ name, localization: 'field', schema: {
    title: text({ localized: true }), weight: number({ localized: false }),
  } })
  return withModel(localized, async (api, actor) => {
    const create = weight => api.create({ model: name, locale: 'en', data: { title: 'Source', weight } }, { actor })
    await create(0)
    const selected = await create(1)
    const query = { model: name, locale: 'pl', where: {
      not: { and: [{ $translation: { eq: 'missing' } }, { weight: { eq: 0 } }] },
    } }
    expect((await api.find(query, { actor })).results.map(row => row.id)).toEqual([selected.id])
    expect(await api.count(query, { actor })).toBe(1)
  })
})
