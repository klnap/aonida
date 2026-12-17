import { expect, test } from 'vite-plus/test'
import type { CompiledSchema } from 'aonida/models/schema'
import type { HumanActor, MachineActor } from 'aonida/contracts/actor'
import { PermissionRegistry } from '../auth/permissions.js'
import { importExportModule } from './module.js'
import { importExportAuthorization } from './authorization.js'

const model = 'posts'
const schema = { models: [
  { id: model, localization: 'field', fields: [
    { type: 'text', name: 'title', path: 'title', localized: true },
    { type: 'text', name: 'code', path: 'code', localized: false },
    { type: 'group', name: 'meta', path: 'meta', fields: [
      { type: 'text', name: 'label', path: 'meta.label' },
      { type: 'text', name: 'note', path: 'meta.note' },
    ] },
    { type: 'relationship', name: 'author', path: 'author', relationTo: 'authors' },
  ] },
  { id: 'authors', fields: [{ type: 'text', name: 'name', path: 'name' }] },
] } as unknown as CompiledSchema
const runtime = {
  schema, permissions: new PermissionRegistry([importExportModule]),
  api: { async assertRecordAccess() { throw new Error('Record denied') } },
}
const base = ['transfer:export', 'transfer:import', 'documents:read', 'documents:write', 'model.posts:read', 'model.posts:create']
const editor = (...permissions: string[]): HumanActor => ({
  type: 'user', id: 'user:editor', name: 'Editor', email: 'editor@example.test', superAdmin: false,
  permissions: [...base, ...permissions],
})
const denied = { code: 'TRANSFER_ACCESS_DENIED' }
const read = (field: string) => ({ model, operation: 'read' as const, fields: [field] })
const write = (values: Record<string, string | Record<string, string>>) => ({
  model, operation: 'write' as const, fields: Object.keys(values), values,
})
const authorize = (actor: HumanActor | MachineActor | undefined, mode: 'import' | 'export' = 'export') =>
  importExportAuthorization(runtime, {}, actor, model, 'en', 'draft', mode)

test('transfer grants stay bound to the selected model before record access', async () => {
  expect(() => authorize(undefined)).toThrowError(expect.objectContaining(denied))
  const access = authorize(editor('field.posts.title:read'))
  expect(() => access.assertModel({ model: 'authors', operation: 'read' })).toThrowError(expect.objectContaining(denied))
  expect(() => access.assertFields({ ...read('title'), model: 'authors' })).toThrowError(expect.objectContaining(denied))
  await expect(access.assertDocument({ model: 'authors', id: 'a', operation: 'read' })).rejects.toMatchObject(denied)
  await expect(access.assertDocument({ model, id: 'p', operation: 'read' })).rejects.toThrow('Record denied')
})

test('partial group grants allow a selected leaf but never the group, siblings or unknown fields', () => {
  const access = authorize(editor('field.posts.meta:read', 'field.posts.meta.label:read'))
  expect(() => access.assertFields(read('meta.label'))).not.toThrow()
  for (const field of ['meta', 'meta.note', 'meta.unknown', 'unknown']) {
    expect(() => access.assertFields(read(field))).toThrowError(expect.objectContaining(denied))
  }
  expect(() => authorize(editor('field.posts.meta.label:read')).assertFields(read('meta.label'))).toThrow()
})

test('a writable group checks actual children independently of create and update rights', () => {
  const access = authorize(editor('field.posts.meta:write', 'field.posts.meta.label:write'), 'import')
  expect(() => access.assertModel({ model, operation: 'create' })).not.toThrow()
  expect(() => access.assertModel({ model, operation: 'update' })).toThrow()
  expect(() => access.assertFields(write({ meta: { label: 'Allowed' } }))).not.toThrow()
  expect(() => access.assertFields(write({ meta: { note: 'Denied' } }))).toThrow()
  expect(() => access.assertFields({ model, operation: 'write', fields: ['meta'] })).toThrow()
})

test('a fully readable relationship requires a known target and its field grants', () => {
  const grants = ['field.posts.author:read', 'model.authors:read']
  expect(() => authorize(editor(...grants)).assertFields(read('author'))).toThrow()
  const access = authorize(editor(...grants, 'field.authors.name:read'))
  expect(() => access.assertFields(read('author'))).not.toThrow()
})

test('locale-scoped imports can only write their localized leaf and cannot read drafts implicitly', () => {
  const actor: MachineActor = { type: 'machine', id: 'key:1', name: 'Importer', kind: 'secret', access: {
    models: [model], locales: ['en'], permissions: base,
    fields: [{ model, fields: ['title', 'code'].map(path => ({ path, read: true, write: true })) }],
  } }
  const access = authorize(actor, 'import')
  expect(() => access.assertFields(write({ title: 'Allowed' }))).not.toThrow()
  expect(() => access.assertFields(write({ code: 'Shared' }))).toThrow()
  expect(() => access.assertFields({ ...write({ title: 'Outside' }), locale: 'pl' })).toThrow()
  expect(() => access.assertFields(read('title'))).toThrow()
  const published = importExportAuthorization(runtime, {}, actor, model, 'en', 'published', 'export')
  expect(() => published.assertFields(read('title'))).not.toThrow()
})
