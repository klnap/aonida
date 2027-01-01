import { expect, test } from 'vite-plus/test'
import type { CompiledField, CompiledModel } from 'aonida/models/schema'
import { isRoleSupportedField, roleCanReadRelationshipTargets, projectRoleDocument, isRoleQueryablePath } from './field-access.js'
import { authorizeRoleFieldWrite } from './permissions.js'
import { authorizeMediaAccess, createManagementPolicy } from './management-policy.js'

const field = (name: string, type: string, extra: Partial<CompiledField> = {}): CompiledField => ({
  name, path: name, type, dataType: 'json', localized: false, required: false, unique: false, trackChanges: true, ...extra,
})

const model = (id: string, fields: readonly CompiledField[]): CompiledModel => ({
  id, idPrefix: id, singleton: false, publishing: false, contentPublic: false, localization: 'none', fields,
  lifecycle: { drafts: false, revisions: false },
})

test('complex values have one field boundary and cannot become scalar filter paths', () => {
  const fields = ['richText', 'table', 'json'].map(type => field(type, type))
  const grants = ['field.post.json:read']
  expect(fields.every(isRoleSupportedField)).toBe(true)
  expect(projectRoleDocument('post', { id: 'p', json: { ok: true }, richText: {}, table: [] }, fields, grants))
    .toEqual({ id: 'p', json: { ok: true } })
  expect(isRoleQueryablePath('post', fields, 'json.ok', grants)).toBe(false)
})

test('array replacement cannot remove ungranted children by omission', () => {
  const rows = field('rows', 'array', { fields: [field('title', 'text'), field('notes', 'text')] })
  const grants = ['field.post.rows:write', 'field.post.rows.title:write']
  expect(authorizeRoleFieldWrite('post', rows, [], grants)).toBe(false)
  expect(authorizeRoleFieldWrite('post', rows, [], [...grants, 'field.post.rows.notes:write'])).toBe(true)
})

test('nested Media usage requires independent Media and target access', () => {
  const rows = field('rows', 'array', { fields: [field('cover', 'assetUsage', { relationTo: 'asset' })] })
  const target = { ...model('asset', [field('title', 'text')]), upload: { storage: 'local', mimeTypes: ['image/png'], maxSizeBytes: 1024 } }
  const grants = ['model.asset:read', 'field.asset.title:read']
  expect(roleCanReadRelationshipTargets([rows], [target], grants)).toBe(false)
  grants.push('media:read')
  expect(roleCanReadRelationshipTargets([rows], [target], grants)).toBe(true)
  expect(roleCanReadRelationshipTargets([rows], [{ ...target, access: { read: false } }], grants)).toBe(false)
})

test('replacement checks retain the enclosing block permission path', () => {
  const rows = field('rows', 'array', { fields: [field('title', 'text')] })
  const grants = ['field.post.hero.sections.rows:write', 'field.post.hero.sections.rows.title:write']
  expect(authorizeRoleFieldWrite('post', rows, [], grants, 'sections.rows', 'hero')).toBe(true)
  expect(authorizeRoleFieldWrite('post', rows, [], grants, 'sections.rows', 'other')).toBe(false)
})

test('global ranking is independent of unrelated grants, contextual ranking checks its actual source', async () => {
  const product = { ...model('product', [field('title', 'text')]), orderable: true as const }
  const category = model('category', [field('label', 'text')])
  const policy = createManagementPolicy({
    schema: { models: [product, category] },
    project: { get: async () => { throw new Error('Unexpected locale lookup') } },
    translation: { eligibleFields: () => [] },
    ordering: { sources: async () => ({ model: 'product', enabled: true, version: 1, sources: [
      { key: 'catalog', label: 'Catalog', contextModel: 'category', field: 'products', direction: 'context-to-member', enabled: true },
    ] }) },
  }, async request => request.json(), () => ({}), async () => undefined)
  const permissions = ['documents:read', 'model.product:read', 'field.product.title:read']
  const decide = (path: string, method = 'GET') => policy.authorizeRoleManagement(
    new Request('http://localhost/api/admin/management/v1/models/product/ordering' + path,
      { method, ...(method === 'PUT' ? { body: JSON.stringify({ source: 'catalog' }) } : {}) }),
    method, { type: 'user', id: 'editor', name: 'Editor', email: 'editor@example.test', superAdmin: false, permissions, roles: [] })
  expect((await decide('/sources')).allowed).toBe(true)
  expect((await decide('?source=global')).allowed).toBe(true)
  expect((await decide('/contexts?source=catalog')).allowed).toBe(false)
  permissions.push('documents:write', 'model.product:update', 'field.product.title:write')
  expect((await decide('', 'PUT')).allowed).toBe(false)
  permissions.push('model.category:read', 'field.category.label:read')
  expect((await decide('/contexts?source=catalog')).allowed).toBe(true)
  expect((await decide('', 'PUT')).allowed).toBe(true)
  expect((await decide('?source=unknown')).allowed).toBe(false)
})

test('schedule management uses the persisted model and rechecks field and action grants', async () => {
  const models = ['article', 'page'].map(id => ({ ...model(id, [field('title', 'text')]), publishing: true }))
  const policy = createManagementPolicy({
    schema: { models },
    project: { get: async () => { throw new Error('Unexpected locale lookup') } },
    translation: { eligibleFields: () => [] },
    ordering: { sources: async () => { throw new Error('Unexpected ordering lookup') } },
  }, async request => request.json(), () => ({}), async id => new Map([['first', 'article'], ['second', 'page']]).get(id))
  const permissions = ['documents:read', 'model.article:read', 'field.article.title:read', 'field.article.title:write', 'publication:schedule-manage']
  const decide = (path: string, method = 'GET') => policy.authorizeRoleManagement(
    new Request('http://localhost/api/admin/management/v1/publication-schedules/' + path, { method }),
    method, { type: 'user', id: 'editor', name: 'Editor', email: 'editor@example.test', superAdmin: false, permissions })
  expect((await decide('first')).allowed).toBe(true)
  expect((await decide('first/cancel', 'POST')).allowed).toBe(true)
  expect((await decide('first/retry', 'POST')).allowed).toBe(false)
  expect((await decide('second?model=article')).allowed).toBe(false)
  expect((await decide('second/cancel?model=article', 'POST')).allowed).toBe(false)
  expect((await decide('missing')).allowed).toBe(false)
  permissions.splice(permissions.indexOf('field.article.title:read'), 1)
  expect((await decide('first')).allowed).toBe(false)
})

test('mixed groups authorize each submitted leaf in the selected edit scope', () => {
  const details = field('details', 'group', { fields: [
    field('headline', 'text', { localized: true }), field('summary', 'text'), field('protected', 'text'),
  ] })
  const grants = ['field.post.details:write', 'field.post.details.headline:write', 'field.post.details.summary:write']
  const canWrite = (data: unknown, localized: boolean) =>
    authorizeRoleFieldWrite('post', details, data, grants, 'details', undefined, localized)
  expect(canWrite({ headline: 'Visible' }, true)).toBe(true)
  expect(canWrite({ summary: 'Shared' }, false)).toBe(true)
  expect(canWrite({ summary: 'Shared' }, true)).toBe(false)
  expect(canWrite({ headline: 'Hidden' }, false)).toBe(false)
  expect(canWrite({ protected: 'Denied' }, false)).toBe(false)
})

test('record hints respect machine and delegated operation, field and locale limits', () => {
  const post = { ...model('post', [field('title', 'text', { localized: true }), field('slug', 'text')]), publishing: true, localization: 'field' as const }
  const policy = createManagementPolicy({
    schema: { models: [post] },
    project: { get: async () => { throw new Error('Unexpected locale lookup') } },
    translation: { eligibleFields: () => [] },
    ordering: { sources: async () => { throw new Error('Unexpected ordering lookup') } },
  }, async request => request.json(), () => ({}), async () => undefined)
  const reader = { type: 'machine', kind: 'secret', id: 'key:reader', name: 'Reader',
    access: { permissions: ['documents:read'], models: ['post'], locales: '*' } } as const
  const none = { update: false, delete: false, restore: false, publish: false, unpublish: false }
  expect(policy.restrictedRecordCapabilities(reader, post, 'en')).toEqual(none)
  const editor = { ...reader, access: { ...reader.access, permissions: ['documents:write', 'publication:publish', 'trash:write'],
    fields: [{ model: 'post', fields: [{ path: 'title', read: true, write: true }] }] } } as const
  expect(policy.restrictedRecordCapabilities(editor, post, 'en')).toEqual({ ...none, update: true })
  const grant = { type: 'delegated', id: 'grant:editor', name: 'Editor', clientId: 'editor', grantedBy: 'user:editor',
    access: { permissions: editor.access.permissions, models: ['post'], locales: ['en'] } } as const
  expect(policy.restrictedRecordCapabilities(grant, post, 'pl')).toEqual(none)
  expect(policy.restrictedRecordCapabilities(grant, post, 'en')).toEqual({ ...none, update: true })
})

test('Media catalog, upload, deletion and reverse usage enforce separate grants', () => {
  const asset = { ...model('asset', [field('title', 'text')]), upload: { storage: 'local', mimeTypes: ['image/png'], maxSizeBytes: 1024 } }
  const models = [asset, model('post', [field('title', 'text')])]
  const permissions = ['media:read', 'model.asset:read', 'field.asset.title:read']
  const actor = { type: 'user', id: 'editor', name: 'Editor', email: 'editor@example.test', superAdmin: false, permissions } as const
  const decide = (operation: string, selected?: string[]) =>
    authorizeMediaAccess(models, actor, operation, 'asset', selected).allowed
  expect(decide('listMedia', ['asset'])).toBe(true)
  for (const selection of [[], ['asset', 'asset'], ['asset', 'post'], ['missing']])
    expect(decide('listMedia', selection)).toBe(false)
  permissions.push('media:write', 'model.asset:create')
  expect(decide('uploadMediaFile')).toBe(false)
  permissions.push('field.asset.title:write')
  expect(decide('uploadMediaFile')).toBe(true)
  expect(decide('deleteMedia')).toBe(false)
  permissions.push('media:delete')
  expect(decide('deleteMedia')).toBe(false)
  expect(decide('previewMediaRetirement')).toBe(false)
  expect(decide('revalidateMediaRetirement')).toBe(false)
  expect(decide('confirmMediaRetirement')).toBe(false)
  permissions.push('model.asset:delete')
  expect(decide('deleteMedia')).toBe(true)
  expect(decide('previewMediaRetirement')).toBe(true)
  expect(decide('revalidateMediaRetirement')).toBe(true)
  expect(decide('confirmMediaRetirement')).toBe(true)
  permissions.push('references:read', 'model.post:read')
  expect(decide('getMediaUsage')).toBe(false)
  permissions.push('field.post.title:read')
  expect(decide('getMediaUsage')).toBe(true)
  expect(authorizeMediaAccess([asset, { ...models[1]!, access: { read: false } }], actor, 'getMediaUsage', 'asset').allowed).toBe(false)
})

test('scoped Management requests enforce field, locale and publication bounds before dispatch', async () => {
  const article = { ...model('article', ['title', 'note'].map(name => field(name, 'text', { localized: true }))),
    publishing: true, localization: 'field' as const }
  const policy = createManagementPolicy({
    schema: { models: [article] },
    project: { get: async () => { throw new Error('Unexpected locale lookup') } },
    translation: { eligibleFields: () => [] },
    ordering: { sources: async () => { throw new Error('Unexpected ordering lookup') } },
  }, async request => request.json(), value => JSON.parse(value), async () => undefined)
  const actor = { type: 'machine', kind: 'secret', id: 'key:editor', name: 'Editor', access: {
    permissions: ['documents:read', 'documents:write'], models: ['article'], locales: ['pl'],
    fields: [{ model: 'article', fields: [{ path: 'title', read: true, write: true }] }],
  } } as const
  const path = 'http://localhost/api/admin/management/v1/models/article/documents'
  const list = async (query: string) => (await policy.authorizeRestricted(new Request(path + '?locale=pl&' + query), 'GET', actor)).allowed
  expect(await list('stage=published&fields=title&sort=title')).toBe(true)
  expect(await list('fields=title')).toBe(false)
  for (const extra of ['fields=title,note', 'sort=-note', 'where=' + encodeURIComponent(JSON.stringify({ note: 'hidden' }))])
    expect(await list('stage=published&' + extra)).toBe(false)
  const edit = async (patch: object) => (await policy.authorizeRestricted(new Request(path + '/doc', {
    method: 'PATCH', body: JSON.stringify({ locale: 'pl', scope: 'localized', data: { title: 'New' }, ...patch }),
  }), 'PATCH', actor)).allowed
  expect(await edit({})).toBe(true)
  for (const patch of [{ locale: 'en' }, { scope: 'shared' }, { data: { title: 'New', note: 'private' } }, { data: null }])
    expect(await edit(patch)).toBe(false)
})
