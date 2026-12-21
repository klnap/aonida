import { randomBytes } from 'node:crypto'
import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { Model, text, email, boolean, number, json, group } from '../src/models/declarations.js'

const customer = Model.collection({ name: 'customer', encrypted: true, localization: 'none',
  fields: { email: email({ unique: true }), publicName: text({ encrypted: false }), notes: text(),
    active: boolean(), balance: number(), details: json(), contact: group({ fields: { name: text() } }) } })
const memo = Model.collection({ name: 'memo', localization: 'none', lifecycle: { drafts: true, revisions: true },
  fields: { title: text({ encrypted: true, index: true }), category: text() } })
const key = randomBytes(32).toString('base64')
const config = { models: [customer, memo], encryption: { key } }
const secret = 'confidential-Łódź'
async function fixture(url, definition = config) {
  const schema = compilePostgresSchema(compileAppSchema(definition))
  await migrate({ url, folder: playgroundMigrations })
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
  try { await orm.schema.create() } finally { await orm.close() }
  expect(await diffSchema({ url, schema })).toEqual([])
  return createAppServices({ ...definition, database: postgres({ url }) })
}

test('encrypted records preserve values, constraints and unchanged bytes without secondary plaintext', () => withDatabase(async (url, sql) => {
  const app = await fixture(url)
  const { api } = app
  try {
    const model = 'customer'
    const data = { email: 'customer@example.org', publicName: 'Open', notes: secret, balance: 0, active: false, details: { list: [0, false, ''] }, contact: { name: secret } }
    const writes = await Promise.allSettled([api.create({ model, data }), api.create({ model, data })])
    expect(writes.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(writes.find(r => r.status === 'rejected').reason.code).toBe('UNIQUE_CONFLICT')
    const { id, version } = writes.find(r => r.status === 'fulfilled').value
    expect((await api.find({ model, where: { email: { eq: data.email } } })).results).toMatchObject([{ ...data, id }])
    const [raw] = await sql`select * from customer`
    expect(Buffer.isBuffer(raw.notes_sealed)).toBe(true)
    expect(raw.notes_sealed.includes(secret)).toBe(false)
    await api.update({ model, id, expectedVersion: version, data: { publicName: 'New' } })
    expect((await sql`select notes_sealed from customer`)[0].notes_sealed).toEqual(raw.notes_sealed)
    await expect(api.find({ model, where: { notes: { contains: 'x' } } })).rejects.toThrow()
    await expect(api.find({ model, sort: 'email' })).rejects.toThrow()
    expect(JSON.stringify(await sql`select * from operation_logs`)).not.toContain(secret)
    await sql`update customer set notes_sealed = email_sealed`
    await expect(api.findById({ model, id })).rejects.toThrow()
  } finally { await app.close() }
}), 60000)

test('draft, publication and revision projections compare logical values', () => withDatabase(async (url, sql) => {
  const app = await fixture(url)
  const { api } = app
  try {
    const model = 'memo'
    const draft = await api.create({ model, data: { title: secret, category: 'A' } })
    const record = { model, id: draft.id }
    expect(await api.findById(record)).toMatchObject({ title: secret })
    const revision = (await api.findRevisions(record)).results[0]
    expect(await api.findRevision({ ...record, revisionId: revision.id })).toMatchObject({ snapshot: { title: secret } })
    const published = await api.publish({ ...record, expectedVersion: draft.version })
    expect(await api.findById({ ...record, stage: 'published' })).toMatchObject({ title: secret })
    expect((await api.find({ model, publication: 'modified' })).results).toHaveLength(0)
    await api.update({ ...record, data: { title: secret + '2' }, expectedVersion: published.version })
    expect((await api.find({ model, publication: 'modified' })).results).toHaveLength(1)
    expect(JSON.stringify(await sql`select * from memo_revisions`)).not.toContain(secret)
    expect(JSON.stringify(await sql`select * from operation_logs`)).not.toContain(secret)
  } finally { await app.close() }
}), 60000)

test('locale and document identity bind protected values, including revisions', () => withDatabase(async (url, sql) => {
  const definition = { encryption: { key }, models: [Model.collection({ name: 'notice',
    localization: 'field', encrypted: true, lifecycle: { drafts: true, revisions: true },
    fields: { title: text({ localized: true, unique: true }), notes: text() } })] }
  const app = await fixture(url, definition)
  try {
    const { api } = app
    const model = 'notice'
    const initial = await api.create({ model, locale: 'pl', data: { title: secret, notes: secret } })
    const record = { model, id: initial.id }
    const published = await api.publish({ ...record, locale: 'pl', expectedVersion: initial.version })
    const translated = await api.createLocale({ ...record, locale: 'en', expectedVersion: published.version, data: { title: secret } })
    await api.publish({ ...record, locale: 'en', expectedVersion: translated.version })
    expect((await api.find({ model, locale: 'pl', where: { title: { eq: secret } } })).results).toMatchObject([{ title: secret }])
    await sql`update notice_locales set title_sealed = (select title_sealed from notice_locales where locale='pl') where locale='en'`
    await expect(api.findById({ ...record, locale: 'en', stage: 'published' })).rejects.toThrow()
  } finally { await app.close() }
}), 60000)
