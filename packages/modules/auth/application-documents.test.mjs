import { expect, test } from 'vite-plus/test'
import { authorizeApplicationDocument } from './application-documents.js'

const post = {
  id: 'post',
  localization: 'document',
  publishing: true,
  fields: ['title', 'notes'].map((name) => ({ name, path: name, type: 'text', localized: true })),
}
const editor = {
  type: 'user',
  id: 'editor',
  superAdmin: false,
  permissions: [
    'documents:read',
    'documents:write',
    'content:draft',
    'publication:publish',
    'revisions:read',
    'model.post:read',
    'model.post:update',
    'model.post:create',
    'model.post:publish',
    'field.post.title:read',
    'field.post.title:write',
  ],
}
const authorize = (method, input = {}, actor = editor, model = post) =>
  authorizeApplicationDocument(method, { model: 'post', locale: 'en', ...input }, actor, [model])
const denied = (fn) => expect(fn).toThrow(expect.objectContaining({ code: 'RECORD_ACCESS_DENIED' }))

test('role projection preserves pagination, null results and write receipts without revealing private fields', () => {
  const full = {
    id: 'abc',
    title: 'News',
    notes: 'private',
    version: 3,
    metadata: { internal: true },
  }
  const visible = { id: 'abc', title: 'News', version: 3 }
  const page = authorize('find', { where: { title: { eq: 'News' } }, sort: ['-title'] })
  expect(page({ docs: [full], totalDocs: 1 })).toEqual({ docs: [visible], totalDocs: 1 })
  for (const method of ['findOne', 'findById', 'create', 'update']) {
    const project = authorize(method, { data: { title: 'News' }, scope: 'localized' })
    expect(project(full)).toEqual(visible)
    expect(project(null)).toBeNull()
  }
  expect(full.notes).toBe('private')
})

test('filters, counts and sorting cannot reveal an unreadable field or bypass locale restrictions', () => {
  for (const options of [
    { where: { or: [{ title: { eq: 'News' } }, { notes: { eq: 'private' } }] } },
    { sort: ['title', '-notes'] },
    { allLocales: true },
    { locale: undefined },
    { locale: '???' },
    { translation: 'missing' },
    { publication: 'published' },
  ])
    denied(() => authorize('find', options))
  denied(() => authorize('count', { where: { notes: { exists: true } } }))
  denied(() => authorize('find', {}, { ...editor, permissions: ['documents:read'] }))
  denied(() => authorize('find', {}, { type: 'machine', kind: 'publishable' }))
  for (const changes of [{ upload: true }, { singleton: true }, { hierarchy: true, access: {} }])
    denied(() => authorize('find', {}, editor, { ...post, ...changes }))
})

test('editor writes reject managed attributes, scope escalation and hidden field changes', () => {
  const data = { title: 'News' }
  for (const options of [
    { metadata: {} },
    { parentId: 'parent' },
    { hierarchyLocale: 'pl' },
    { stage: 'draft' },
    { expectedUpdatedAt: '2026-01-01' },
    { impactToken: 'stale' },
    { includeShared: true },
    { scope: 'shared' },
    { scope: undefined },
    { data: [] },
    { data: { ...data, notes: 'hidden' } },
  ])
    denied(() => authorize('update', { data, scope: 'localized', ...options }))
  denied(() => authorize('create', { data, id: 'assigned' }))
  denied(() => authorize('create', { data, includeShared: true }))
})

test('publication requires complete visibility, write authority and publishing support', () => {
  const reader = { ...editor, permissions: [...editor.permissions, 'field.post.notes:read'] }
  const publisher = { ...reader, permissions: [...reader.permissions, 'field.post.notes:write'] }
  denied(() => authorize('publish'))
  denied(() => authorize('publish', {}, reader))
  denied(() => authorize('publish', {}, publisher, { ...post, publishing: false }))
  denied(() =>
    authorize('publishAll', { locale: undefined }, publisher, { ...post, localization: 'none' }),
  )
  expect(authorize('publish', {}, publisher)({ title: 'Live', notes: 'confirmed' })).toEqual({
    title: 'Live',
    notes: 'confirmed',
  })
})
