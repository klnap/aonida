import { randomBytes } from 'node:crypto'
import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { Model, text, email, boolean, number, json, group, datetime, bigInteger, decimal, array, date } from '../src/models/declarations.js'

const customer = Model({ name: 'customer', encrypted: true, localization: 'none',
  schema: { email: email({ required: false, unique: true }), publicName: text({ required: false, encrypted: false }), notes: text({ required: false }),
    active: boolean({ required: false }), balance: number({ required: false }), details: json({ required: false }), contact: group({ required: false, fields: { name: text({ required: false }) } }) } })
const memo = Model({ name: 'memo', localization: 'none', lifecycle: { drafts: true, revisions: true },
  schema: { title: text({ required: false, encrypted: true, index: true }), category: text({ required: false }) } })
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
  const definition = { encryption: { key }, models: [Model({ name: 'notice',
    localization: 'field', encrypted: true, lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false, localized: true, unique: true }), notes: text({ required: false }) } })] }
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

import { maintainEncryption, transitionMarker } from '../src/database/postgres/encryption-maintenance.js'

test('owner-staged conversion survives interruption and rotation leaves editorial versions intact', () => withDatabase(async (url, sql) => {
  const define = encrypted => ({ models: [Model({ name: 'contract', localization: 'none',
    lifecycle: { drafts: true, revisions: true }, schema: { notes: text({ required: false, encrypted }) } })], encryption: { key } })
  const original = await fixture(url, define(false))
  const model = 'contract'
  const ids = []
  try {
    for (let i = 0; i < 3; i++) {
      const row = await original.api.create({ model, data: { notes: secret + i } })
      await original.api.publish({ model, id: row.id, expectedVersion: row.version })
      ids.push(row.id)
    }
  } finally { await original.close() }
  const convert = { path: 'notes', direction: 'protect' }
  const marker = transitionMarker(model, convert)
  await sql.unsafe('alter table contract add notes_sealed bytea, add ' + marker + ' boolean not null default true')
  await sql.unsafe('alter table contract_revisions add ' + marker + ' boolean not null default true')
  await expect(createAppServices({ ...define(true), database: postgres({ url }) })).rejects.toThrow(/conversion/)
  const schema = compileAppSchema(define(true))
  const options = { url, model, schema, encryption: { key }, convert, batch: 1, apply: true }
  await expect(maintainEncryption({ ...options, progress() { throw Error('Stop') } })).rejects.toThrow()
  expect((await sql`select * from contract where notes_sealed is not null`)).toHaveLength(1)
  await maintainEncryption(options)
  expect(JSON.stringify(await sql`select changes from operation_logs where resource_model='contract'`)).not.toContain(secret)
  expect((await maintainEncryption(options)).changed).toBe(0)
  await sql.unsafe('alter table contract drop notes, drop ' + marker)
  await sql.unsafe('alter table contract_revisions drop ' + marker)
  const encryption = { indexKey: key, activeKey: 'next', keys: { default: key, next: randomBytes(32).toString('base64') } }
  const rotation = { url, schema, model, encryption, rotate: true }
  const before = await sql`select id,version,updated_at from contract order by id`
  expect((await maintainEncryption(rotation)).previous).toBeGreaterThan(3)
  await maintainEncryption({ ...rotation, apply: true })
  expect((await maintainEncryption(rotation)).previous).toBe(0)
  expect(await sql`select id,version,updated_at from contract order by id`).toEqual(before)
  const app = await createAppServices({ ...define(true), encryption: { ...encryption, keys: { next: encryption.keys.next } }, database: postgres({ url }) })
  try { expect(await app.api.findById({ model, id: ids[1] })).toMatchObject({ notes: secret + '1' }) } finally { await app.close() }
  const disclose = { path: 'notes', direction: 'disclose' }
  const reverse = transitionMarker(model, disclose)
  await sql.unsafe('alter table contract add notes numeric, add ' + reverse + ' boolean not null default true')
  await sql.unsafe('alter table contract_revisions add ' + reverse + ' boolean not null default true')
  const restore = { ...options, encryption, convert: disclose }
  await expect(maintainEncryption(restore)).rejects.toThrow(/logical column/)
  await sql`alter table contract alter column notes type text`
  await maintainEncryption({ ...restore, apply: false })
  expect(await sql`select notes from contract where notes is not null`).toHaveLength(0)
  await maintainEncryption(restore)
  expect((await maintainEncryption(restore)).changed).toBe(0)
  expect((await sql`select notes from contract order by notes`).map(row => row.notes)).toEqual(ids.map((_, i) => secret + i))
  expect(JSON.stringify(await sql`select snapshot from contract_revisions`)).toContain(secret)
}), 60000)

test('module relocation, rollback, access and non-public history stay independent of key selection', () => withDatabase(async (url, sql) => {
  const definition = Model({ name: 'agreement', localization: 'none',
    lifecycle: { drafts: false, revisions: true },
    schema: { title: text({ required: false, encrypted: true }), secret: text({ required: false, encrypted: true, sensitive: true }),
      account: text({ required: false }), contact: email({ required: false, encrypted: true }) },
    indexes: [{ fields: ['account','contact'], unique: true }],
    access: { read: { account: { eq: 'allowed' } }, revision: { account: { eq: 'allowed' } } } })
  const setup = { models: [definition], encryption: { key } }
  const first = await fixture(url, setup)
  const model = 'agreement'
  const data = { title: secret, secret: 'private-marker', account: 'allowed', contact: 'me@example.org' }
  let record
  try {
    await expect(first.api.transaction(async api => {
      await api.create({ model, data })
      throw Error('abort')
    })).rejects.toThrow()
    expect(await sql`select * from agreement`).toHaveLength(0)
    expect(await sql`select * from agreement_revisions`).toHaveLength(0)
    record = await first.api.create({ model, data })
    await expect(first.api.create({ model, data })).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
    await first.api.create({ model, data: { ...data, account: 'denied' } })
  } finally { await first.close() }
  const next = await createAppServices({ models: [], modules: [{ name: 'contracts', models: [definition] }],
    encryption: { key }, database: postgres({ url }) })
  try {
    const ref = { model, id: record.id }
    expect((await next.api.find({ model, where: { contact: { eq: data.contact } } })).results).toMatchObject([{ id: record.id }])
    const revision = (await next.api.findRevisions(ref)).results[0]
    const detail = await next.api.findRevision({ ...ref, revisionId: revision.id })
    expect(detail.snapshot.title).toBe(secret)
    expect(detail.snapshot).not.toHaveProperty('secret')
    await expect(next.api.find({ model, where: { secret: { eq: 'private-marker' } } })).rejects.toThrow()
    const changed = await next.api.update({ ...ref, data: { title: 'replacement' }, expectedVersion: record.version })
    const restored = await next.api.restoreRevision({ ...ref, revisionId: revision.id, expectedVersion: changed.version })
    expect(restored.title).toBe(secret)
  } finally { await next.close() }
}), 60000)

import { preparePostgresSearch, backfillPostgresSearch } from '../src/database/postgres/search-provisioning.js'
test('a protected cutover requires a complete projection rebuild and excludes the former search source', () => withDatabase(async (url, sql) => {
  const definition = encrypted => ({ models: [Model({ name: 'supplier', localization: 'none',
    schema: { name: text({ required: false, encrypted }), category: text({ required: false }) } })], encryption: { key } })
  const before = definition(false)
  const app = await fixture(url, before)
  const reindex = async schema => {
    await preparePostgresSearch({ url, schema }, { rebuild: true })
    for (let count = 0; count < 10; count++) if ((await backfillPostgresSearch({ url, schema }, 10)).ready) return
    throw Error('Search not ready')
  }
  try {
    await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
    await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
    await reindex(compileAppSchema(before))
    await app.api.create({ model: 'supplier', data: { name: secret, category: 'open' } })
    expect(JSON.stringify(await sql`select * from aonida_search_entries where model='supplier'`)).toContain(secret)
  } finally { await app.close() }
  const after = definition(true)
  const schema = compileAppSchema(after)
  const convert = { path: 'name', direction: 'protect' }
  const marker = transitionMarker('supplier', convert)
  await sql.unsafe('alter table supplier add name_sealed bytea, add ' + marker + ' boolean not null default true')
  const options = { model: 'supplier', url, schema, convert, encryption: { key }, apply: true }
  await expect(maintainEncryption(options)).rejects.toThrow(/search:reindex/)
  await reindex(schema)
  await maintainEncryption(options)
  await sql.unsafe('alter table supplier drop name, drop ' + marker)
  const next = await createAppServices({ ...after, database: postgres({ url }) })
  try {
    expect((await next.api.find({ model: 'supplier' })).results).toMatchObject([{ name: secret }])
    const entries = await sql`select * from aonida_search_entries where model='supplier'`
    expect(entries.some(item => item.field === 'name')).toBe(false)
    expect(JSON.stringify(entries)).not.toContain(secret)
  } finally { await next.close() }
}), 60000)

test('singleton payload retains numeric strings, dates and array order', () => withDatabase(async (url, sql) => {
  const definition = { encryption: { key }, models: [Model({ singleton: true, name: 'policy', encrypted: true,
    localization: 'none', schema: { serial: bigInteger({ required: false }), amount: decimal({ required: false, precision: 28, scale: 18 }),
      effective: date({ required: false }), observed: datetime({ required: false }), members: array({ required: false, fields: { name: text({ required: false }) } }) } })] }
  const app = await fixture(url, definition)
  try {
    const data = { serial: '123456789012345678901', amount: '1234567890.123456789012345678',
      effective: '2026-03-01', observed: '2026-03-01T10:12:34.567Z', members: [{ name: secret }, { name: 'Ω' }] }
    const model = 'policy'
    const result = await app.api.update({ model, data })
    expect(await app.api.findById({ model, id: result.id })).toMatchObject(data)
    expect(JSON.stringify(await sql`select * from policy`)).not.toContain(secret)
  } finally { await app.close() }
}), 60000)

test('inline draft bases, copies and indexed equality survive key retirement', () => withDatabase(async (url, sql) => {
  const model = 'brief'
  const models = [Model({ name: model, localization: 'none', encrypted: true,
    lifecycle: { drafts: true, revisions: false }, schema: { title: text({ required: false, index: true }), notes: text({ required: false }) } })]
  const setup = { models, encryption: { key } }
  const app = await fixture(url, setup)
  let original, copy
  try {
    const data = { title: secret, notes: '' }
    original = await app.api.create({ model, data })
    const ref = { model, id: original.id }
    await app.api.publish({ ...ref, expectedVersion: 1 })
    await app.api.update({ ...ref, data: { title: secret + '2' }, expectedVersion: 2 })
    copy = await app.api.create({ model, data, duplicate: true })
    const revisions = await sql`select snapshot, base_snapshot from brief_revisions`
    expect(revisions).toHaveLength(2)
    expect(revisions.some(row => row.base_snapshot?.title)).toBe(true)
    expect(JSON.stringify(revisions)).not.toContain(secret)
  } finally { await app.close() }
  const encryption = { indexKey: key, activeKey: 'next', keys: { default: key, next: randomBytes(32).toString('base64') } }
  const schema = compileAppSchema({ models, encryption })
  await maintainEncryption({ model, schema, url, encryption, rotate: true, apply: true })
  const current = { ...encryption, keys: { next: encryption.keys.next } }
  expect((await maintainEncryption({ model, schema, url, encryption: current })).previous).toBe(0)
  const next = await createAppServices({ models, encryption: current, database: postgres({ url }) })
  try {
    const matches = () => next.api.find({ model, where: { title: { in: [secret] } } })
    expect((await matches()).results).toMatchObject([{ id: copy.id, notes: '' }])
    await next.api.discardDraft({ model, id: original.id, expectedVersion: 3 })
    expect((await matches()).results).toHaveLength(2)
  } finally { await next.close() }
}), 60000)

test('moving an indexed encrypted model preserves ciphertext, revision identity and publication', () => withDatabase(async (url, sql) => {
  const app = await fixture(url)
  const model = 'memo'
  let record, revisionId
  try {
    const draft = await app.api.create({ model, data: { title: secret, category: 'A' } })
    record = { model, id: draft.id }
    revisionId = (await app.api.findRevisions(record)).results[0].id
    await app.api.publish({ ...record, expectedVersion: draft.version })
  } finally { await app.close() }
  const bytes = await sql`select tableoid, * from memo`
  const indexes = await sql`select indexrelid from pg_index where indrelid='memo'::regclass order by indexrelid`
  for (const enabled of [true, false, true]) {
    const definition = { encryption: config.encryption, models: [customer], modules: [{ name: 'editorial', models: [memo], enabled }] }
    const schema = compilePostgresSchema(compileAppSchema(definition))
    expect(await diffSchema({ url, schema })).toEqual([])
    const moved = await createAppServices({ ...definition, database: postgres({ url }) })
    try {
      if (enabled) {
        expect(await moved.api.findById({ ...record, stage: 'published' })).toMatchObject({ title: secret })
        expect(await moved.api.findRevision({ ...record, revisionId })).toMatchObject({ snapshot: { title: secret } })
      } else await expect(moved.api.findById(record)).rejects.toThrow()
    } finally { await moved.close() }
    expect(await sql`select tableoid, * from memo`).toEqual(bytes)
    expect(await sql`select indexrelid from pg_index where indrelid='memo'::regclass order by indexrelid`).toEqual(indexes)
  }
}), 60000)

test('draft presence survives encrypted projections, publication and clearing', () => withDatabase(async (url, sql) => {
  const model = 'protectedNote'
  const note = Model({ name: model, encrypted: true, localization: false, lifecycle: { drafts: true, revisions: true },
    schema: { label: text().optional(), detail: text().nullable() } })
  const app = await fixture(url, { models: [note], encryption: { key } })
  try {
    const { api } = app
    const { id } = await api.create({ model, data: {} })
    const record = { model, id }
    await expect(api.publish({ ...record, expectedVersion: 1 })).rejects.toMatchObject({ code: 'PUBLICATION_VALIDATION_ERROR' })
    const draft = await api.update({ ...record, expectedVersion: 1, data: { label: secret, detail: secret } })
    const published = await api.publish({ ...record, expectedVersion: draft.version })
    const cleared = await api.update({ ...record, expectedVersion: published.version, data: { detail: null } })
    expect(await api.findById(record)).toMatchObject({ label: secret, detail: null })
    expect(await api.findById({ ...record, stage: 'published' })).toMatchObject({ label: secret, detail: secret })
    await api.publish({ ...record, expectedVersion: cleared.version })
    expect(await api.findById({ ...record, stage: 'published' })).toMatchObject({ label: secret, detail: null })
    expect(JSON.stringify(await sql`select * from protected_note_revisions`)).not.toContain(secret)
  } finally { await app.close() }
}), 60000)
