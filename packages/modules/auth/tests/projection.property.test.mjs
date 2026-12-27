import { expect, test } from 'vite-plus/test'
import fc from 'fast-check'
import {
  actorFieldPermissions,
  projectRoleDocument,
  projectRoleWorkspace,
  roleReadableFields,
  roleFieldScope,
  canManagePublication,
  canOrganize,
  isDocumentSortAllowed,
  nativeUserReferencePermission,
  roleCanReadRelationshipTargets,
} from '../services/authorization/field-access.js'
import { matchesRecordCondition } from '../services/authorization/record-access.js'

const scalar = (name) => ({ name, path: name, type: 'text' })
const fields = [
  scalar('title'),
  { name: 'meta', type: 'group', fields: [scalar('owner'), scalar('notes')] },
]
const post = { id: 'post', fields, orderable: true }
const read = [
  'field.post.title:read',
  'field.post.meta:read',
  'field.post.meta.owner:read',
  'field.post.meta.notes:read',
]
const document = {
  id: 'a',
  title: 'Title',
  meta: { owner: 'Alice', notes: 'private' },
  internal: 'hidden',
}
test('nested grants require both parent and child and never expose unrelated data', () => {
  fc.assert(
    fc.property(fc.subarray(read), fc.string(), (grants, notes) => {
      const allowed = read.map((g) => grants.includes(g))
      const expected = { id: 'a' }
      if (allowed[0]) expected.title = 'Title'
      if (allowed[1] && (allowed[2] || allowed[3]))
        expected.meta = { ...(allowed[2] && { owner: 'Alice' }), ...(allowed[3] && { notes }) }
      const input = { ...document, meta: { owner: 'Alice', notes } }
      expect(projectRoleDocument('post', input, fields, grants)).toEqual(expected)
      expect(roleReadableFields('post', fields, grants)).toEqual(Object.keys(expected).slice(1))
      expect(isDocumentSortAllowed(post, '-meta.owner', grants)).toBe(allowed[1] && allowed[2])
      expect(isDocumentSortAllowed(post, 'meta', grants)).toBe(false)
      expect(input.meta.notes).toBe(notes)
    }),
    { seed: 153101, numRuns: 100 },
  )
})

test('publication and reordering independently enforce complete field and action grants', () => {
  const required = [
    'documents:read',
    'model.post:read',
    ...read,
    ...read.map((g) => g.replace(':read', ':write')),
  ]
  const actions = ['documents:write', 'model.post:update']
  for (const removed of [undefined, ...required, ...actions]) {
    const grants = [...required, ...actions].filter((g) => g !== removed)
    expect(canManagePublication(post, [post], grants), removed).toBe(!required.includes(removed))
    expect(canOrganize(post, [post], grants, true), removed).toBe(!removed)
    expect(canOrganize(post, [post], grants, false), removed).toBe(!removed?.endsWith(':read'))
  }
})

test('relationships and embedded media require readable targets and cannot inherit parent grants', () => {
  const link = { name: 'link', type: 'polymorphicRelationship', targets: ['photo', 'author'] }
  const body = { name: 'body', type: 'richText', richTextFeatures: ['media'] }
  const photo = { id: 'photo', upload: true, fields: [scalar('alt')] }
  const author = { id: 'author', fields: [scalar('name')] }
  const owner = { id: 'post', fields: [link, body, scalar('title')] }
  const grants = [
    'media:read',
    'model.photo:read',
    'field.photo.alt:read',
    'model.author:read',
    'field.author.name:read',
    'field.post.link:read',
    'field.post.link:write',
    'field.post.body:read',
    'field.post.title:read',
  ]
  expect(roleCanReadRelationshipTargets([link, body], [photo, author], grants)).toBe(true)
  for (const missing of grants.slice(0, 5)) {
    const visible = roleFieldScope(
      owner,
      [photo, author],
      grants.filter((g) => g !== missing),
    )
    expect(visible).not.toContain('field.post.link:read')
    expect(visible).not.toContain('field.post.link:write')
    expect(visible.includes('field.post.body:read')).toBe(missing.includes('author'))
    expect(visible).toContain('field.post.title:read')
  }
  for (const target of [
    undefined,
    { ...author, singleton: true },
    { ...author, access: { read: () => true } },
  ]) {
    expect(roleCanReadRelationshipTargets([link], target ? [photo, target] : [photo], grants)).toBe(
      false,
    )
  }
})

test('block grants stay local to their definition and workspace projection drops hidden diagnostics', () => {
  const user = { type: 'userReference', nativeUserDirectory: true, path: 'sections.by', name: 'by' }
  const sections = {
    name: 'sections',
    type: 'blocks',
    blocks: [
      { id: 'quote', fields: [user] },
      { id: 'other', fields: [scalar('by')] },
    ],
  }
  const data = {
    sections: [
      { type: 'other', by: 'secret' },
      { type: 'quote', id: 'q', by: 'editor' },
      { type: 'removed', by: 'x' },
    ],
  }
  const grants = ['field.post.sections:read', 'field.post.quote.sections.by:read']
  expect(nativeUserReferencePermission([sections], 'sections.by')).toEqual({
    path: 'sections.by',
    block: 'quote',
  })
  expect(nativeUserReferencePermission([sections], 'by')).toBeUndefined()
  const w = projectRoleWorkspace(
    { id: 'post', fields: [sections] },
    {
      id: 'a',
      version: 7,
      shared: data,
      hasSharedChanges: true,
      locales: [
        {
          locale: 'fr',
          published: false,
          values: {},
          issues: ['secret'],
          required: 1,
          complete: 1,
        },
        { locale: 'en', published: true, values: data },
      ],
    },
    grants,
  )
  expect(w.shared).toEqual({ sections: [{ type: 'quote', id: 'q', by: 'editor' }] })
  expect(w.hasSharedChanges).toBe(false)
  expect(w.locales[0]).toEqual({
    locale: 'fr',
    published: false,
    values: {},
    started: false,
    status: 'draft',
    issues: [],
    required: 0,
    complete: 0,
  })
  expect(w.locales[1].values).toEqual(w.shared)
  expect(JSON.stringify(w)).not.toContain('secret')
})

test('nested record predicates respect every conjunction, including successful ones', () => {
  fc.assert(
    fc.property(fc.integer(), fc.integer(), fc.boolean(), (n, floor, own) => {
      const rule = {
        and: [{ n: { gte: floor } }, { or: [{ owner: { eq: 'me' } }, { n: { lt: 0 } }] }],
      }
      expect(matchesRecordCondition({ n, owner: own ? 'me' : 'other' }, rule)).toBe(
        n >= floor && (own || n < 0),
      )
    }),
    { seed: 153102, numRuns: 150 },
  )
})

test('an unsupported field blocks publication even alongside fully granted text', () => {
  const grants = [
    'documents:read',
    'model.post:read',
    ...read,
    ...read.map((key) => key.replace(':read', ':write')),
  ]
  const unsupported = {
    ...post,
    fields: [scalar('title'), { ...scalar('meta'), type: 'userReference' }],
  }
  expect(canManagePublication(unsupported, [unsupported], grants)).toBe(false)
})

test('missing target schemas remove relationship access without discarding independent scalar grants', () => {
  const link = { name: 'author', type: 'relationship', relationTo: 'people' }
  const source = { id: 'post', fields: [scalar('title'), link] }
  const target = { id: 'people', fields: [scalar('name')] }
  const permissions = [
    'field.post.title:read',
    'field.post.author:read',
    'field.post.author:write',
    'model.people:read',
    'field.people.name:read',
  ]
  const actor = { type: 'user', superAdmin: false, permissions }
  const scoped = actorFieldPermissions(actor, 'post', source)
  expect(scoped).toContain('field.post.title:read')
  expect(scoped).not.toContain('field.post.author:read')
  expect(scoped).not.toContain('field.post.author:write')
  expect(actorFieldPermissions(actor, 'post', source, [target])).toEqual(permissions)
})
