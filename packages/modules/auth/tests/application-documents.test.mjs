import { expect, test } from 'vite-plus/test'
import { authorizeApplicationDocument } from '../services/authorization/application-documents.js'

const post = {
  id: 'post',
  localization: 'document',
  publishing: true, lifecycle: { drafts: { autosave: false }, revisions: { max: 0 } },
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
  expect(page({ results: [full], pagination: false })).toEqual({ results: [visible], pagination: false })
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

test('ID lookup stays available and filter and sort denials identify the rejected operation', () => {
  expect(authorize('find', { where: { id: { eq: 'abc' } } })({ results: [] })).toEqual({ results: [] })
  expect(() => authorize('find', { where: { notes: { eq: 'x' } } })).toThrow(/cannot filter/)
  expect(() => authorize('find', { sort: [null] })).toThrow(/cannot sort/)
})

test.each(['find', 'findById', 'get'])(
  'secret relationship reads recheck target visibility for %s',
  (method) => {
    const author = { id: 'author', fields: [{ name: 'name', path: 'name', type: 'text' }] }
    const article = {
      ...post,
      singleton: method === 'get',
      fields: [{ name: 'author', path: 'author', type: 'relationship', relationTo: 'author' }],
    }
    const access = {
      permissions: ['documents:read', 'content:draft'],
      models: '*',
      locales: '*',
      fields: [{ model: 'post', fields: [{ path: 'author', read: true, write: false }] }],
    }
    const read = () =>
      authorizeApplicationDocument(
        method,
        { model: 'post', locale: 'en' },
        { type: 'machine', kind: 'secret', id: 'key:test', access },
        [article, author],
      )
    expect(() => read()).toThrow(/Relationship projections/)
    access.fields.push({ model: 'author', fields: [{ path: 'name', read: true, write: false }] })
    const value = { id: 'abc', author: 'person' }
    const project = read()
    expect(method === 'find' ? project({ results: [value] }).results[0] : project(value)).toEqual(value)
    access.fields.pop()
    denied(read)
  },
)

test('relationship projection checks do not replace write authorization for unrelated fields', () => {
  const author = { id: 'author', fields: [{ name: 'name', path: 'name', type: 'text' }] }
  const article = {
    ...post,
    fields: [
      ...post.fields,
      { name: 'author', path: 'author', type: 'relationship', relationTo: 'author' },
    ],
  }
  const key = {
    type: 'machine',
    kind: 'secret',
    id: 'key:test',
    access: {
      permissions: ['documents:write', 'content:draft'],
      models: '*',
      locales: '*',
      fields: [
        {
          model: 'post',
          fields: [
            { path: 'author', read: true, write: false },
            { path: 'title', read: true, write: true },
          ],
        },
      ],
    },
  }
  const update = (data) =>
    authorizeApplicationDocument(
      'update',
      { model: 'post', scope: 'localized', locale: 'en', data },
      key,
      [article, author],
    )
  expect(update({ title: 'Revised' })({ title: 'Revised', notes: 'private' })).toEqual({
    title: 'Revised',
  })
  denied(() => update({ author: 'another' }))
})
