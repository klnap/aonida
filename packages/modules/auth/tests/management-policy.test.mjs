import { expect, test } from 'vite-plus/test'
import { managementOperations } from 'aonida/contracts/management'
import { createManagementPolicy } from '../services/authorization/management-policy.js'

const field = { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: true }
const model = {
  id: 'post',
  fields: [field],
  publishing: true, lifecycle: { drafts: { autosave: false }, revisions: { max: 0 } },
  localization: 'document',
  upload: false,
  singleton: false,
}
const models = [
  model,
  { ...model, id: 'home', singleton: true },
  {
    ...model,
    id: 'photo',
    upload: true,
    localization: 'none',
    publishing: false, lifecycle: { drafts: false, revisions: false },
    fields: [{ ...field, localized: false }],
  },
]
const policy = createManagementPolicy(
  {
    schema: { models },
    project: { get: async () => ({ locales: [{ code: 'pl' }, { code: 'en' }] }) },
    translation: { eligibleFields: () => ['title'] },
  },
  (request) => request.json(),
  JSON.parse,
  async () => undefined,
)
const request = (method, path, body) =>
  new Request('http://localhost/api/admin/management/v1' + path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const role = async (method, path, permissions, body) =>
  (
    await policy.authorizeRoleManagement(request(method, path, body), method, {
      type: 'user',
      id: 'user:editor',
      superAdmin: false,
      permissions,
    })
  ).allowed

test('empty credential grants deny every registered Management method and unknown routes', async () => {
  for (const type of ['machine', 'delegated']) {
    const actor = { type, id: 'restricted', access: { permissions: [], models: '*', locales: '*' } }
    for (const { method, path, id } of [
      ...managementOperations,
      { method: 'get', path: '/unregistered', id: 'unknown' },
    ]) {
      const target = path.replaceAll('{model}', 'post').replace(/\{\w+\}/g, 'test')
      const verb = method.toUpperCase()
      const decision = await policy.authorizeRestricted(
        request(verb, target, ['GET', 'HEAD'].includes(verb) ? undefined : {}),
        verb,
        actor,
      )
      expect(decision.allowed, id).toBe(false)
    }
  }
})

const read = ['model.post:read', 'field.post.title:read']
const publish = [
  'publication:publish',
  'model.post:publish',
  'field.post.title:read',
  'field.post.title:write',
]
const media = ['media:read', 'model.photo:read', 'field.photo.title:read']
const home = ['model.home:read', 'field.home.title:read']
const update = { locale: 'pl', scope: 'localized', data: { title: 'Title' } }
const matrix = [
  ['GET', '/models/post/documents?locale=pl', ['documents:read', 'field.post.title:read']],
  [
    'POST',
    '/models/post/documents',
    [...read, 'model.post:create', 'field.post.title:write'],
    update,
  ],
  [
    'PATCH',
    '/models/post/documents/a',
    [...read, 'model.post:update', 'field.post.title:write'],
    update,
  ],
  ['GET', '/media/photo/a/usage', [...media, 'references:read', ...read, ...home]],
  ['GET', '/models/post/documents?locale=pl', read],
  ['GET', '/models/post/documents/a?locale=en', read],
  ['GET', '/models/home/singleton?locale=en', home],
  [
    'GET',
    '/models/home/singleton?workspace=all&stage=published',
    [...home, 'publication:publish', 'model.home:publish'],
  ],
  [
    'PUT',
    '/models/home/singleton',
    ['field.home.title:read', 'field.home.title:write', 'model.home:update'],
    update,
  ],
  [
    'GET',
    '/models/post/documents/a/revisions',
    ['revisions:read', 'model.post:read', 'field.post.title:read'],
  ],
  ['POST', '/models/post/documents/a/publish', publish],
  [
    'POST',
    '/models/post/documents/a/unpublish',
    ['publication:unpublish', 'model.post:unpublish', 'field.post.title:read'],
  ],
  [
    'POST',
    '/models/post/documents/a/trash',
    ['trash:write', 'model.post:delete', 'field.post.title:read', 'field.post.title:write'],
  ],
  [
    'POST',
    '/models/post/documents/a/trash/restore',
    ['trash:write', 'model.post:update', 'field.post.title:read', 'field.post.title:write'],
  ],
  ['GET', '/models/post/documents/a/impact?operation=publish', ['references:read', ...publish]],
  [
    'GET',
    '/editorial-calendar?model=post',
    ['documents:read', 'publication:schedule-manage', 'model.post:read'],
  ],
  ['GET', '/media?model=photo', media],
  ['GET', '/media/photo/a/metadata', media],
  ['GET', '/media/photo/a/file', media],
  [
    'PATCH',
    '/media/photo/a/metadata',
    [...media, 'media:write', 'model.photo:update', 'field.photo.title:write'],
    { data: { title: 'Title' } },
  ],
  ['GET', '/access/team-role-options', ['teams:write']],
  ['GET', '/access/teams/t/roles', ['teams:read']],
  ['GET', '/access/roles/r/teams', ['teams:read']],
  ['PUT', '/access/teams/t/roles', ['teams:write']],
]
test.each(matrix)(
  '%s %s requires every grant in the specified minimum set',
  async (method, path, grants, body) => {
    expect(await role(method, path, grants, body)).toBe(true)
    for (const grant of grants)
      expect(
        await role(
          method,
          path,
          grants.filter((id) => id !== grant),
          body,
        ),
        grant,
      ).toBe(false)
  },
)

test('localized scope, model kind, catalog and field selection cannot expand grants', async () => {
  const grants = [...new Set(matrix.flatMap((row) => row[2]))]
  expect(await role('GET', '/media?model=photo,photo', grants)).toBe(true)
  for (const path of [
    '/models/home/singleton',
    '/models/home/singleton?locale=fr',
    '/models/post/singleton?locale=pl',
    '/models/post/documents?locale=fr',
    '/models/home/documents?locale=pl',
    '/models/post/documents/a/impact?operation=purge',
    '/media',
    '/media?models=photo',
    '/media?model=photo,post',

    '/trash',
    '/unknown',
  ]) {
    expect(await role('GET', path, grants), path).toBe(false)
  }
  for (const invalid of [
    { locale: 'fr' },
    { locale: 'invalid_locale' },
    { scope: 'shared' },
    { scope: 'other' },
    { data: { secret: 'x' } },
    { data: null },
  ])
    expect(await role('PUT', '/models/home/singleton', grants, { ...update, ...invalid })).toBe(
      false,
    )
})

test('delegated and machine reads require matching locale, model and perspective', async () => {
  for (const type of ['machine', 'delegated']) {
    const actor = {
      type,
      access: { permissions: ['documents:read'], models: ['post'], locales: ['pl'] },
    }
    for (const [model, query, allowed] of [
      ['post', 'locale=PL&stage=published', true],
      ['home', 'locale=pl&stage=published', false],
      ['post', 'locale=en&stage=published', false],
      ['post', 'locale=pl', false],
      ['post', 'stage=published', false],
    ]) {
      const req = request('GET', '/models/' + model + '/documents?' + query)
      expect((await policy.authorizeRestricted(req, 'GET', actor)).allowed).toBe(allowed)
    }
  }
})

test('localized writes reject query/body disagreements, scope overrides and undeclared fields', async () => {
  const grants = [...read, 'model.post:update', 'field.post.title:write']
  for (const invalid of [
    { locale: 'fr' },
    { locale: 'en' },
    { scope: 'shared' },
    { scope: 'document' },
    { includeShared: true },
    { data: { secret: 'x' } },
    { data: null },
  ])
    expect(
      await role('PATCH', '/models/post/documents/a?locale=pl', grants, { ...update, ...invalid }),
    ).toBe(false)
})

const credential = (except, read = true, write = true) => ({
  type: 'machine',
  kind: 'secret',
  id: 'key:test',
  access: {
    permissions: [
      'documents:read',
      'documents:write',
      'content:draft',
      'references:read',
      'revisions:read',
      'publication:publish',
      'media:read',
      'media:write',
      'trash:read',
    ],
    models: '*',
    locales: '*',
    fields: models.map((m) => ({
      model: m.id,
      fields: [{ path: 'title', read: m.id !== except || read, write: m.id !== except || write }],
    })),
  },
})
async function allowed(actor, path, method = 'GET', body) {
  return (await policy.authorizeRestricted(request(method, path, body), method, actor)).allowed
}
test.each([
  '/media/photo/a/usage',
  '/models/post/documents/a/dependencies?direction=incoming',
  '/models/post/documents/a/impact?operation=trash',
])('cross-model inspection checks every target for %s', async (path) => {
  expect(await allowed(credential(), path)).toBe(true)
  for (const target of ['photo', 'post', 'home'])
    expect(await allowed(credential(target, false), path), target).toBe(false)
})

test('secret keys must select readable collections and cannot traverse denied fields via filters or sort', async () => {
  const actor = credential()
  for (const [path, ok] of [
    ['/trash', false],
    ['/trash?model=photo', false],
    ['/trash?model=home', false],
    ['/trash?model=post', true],
    ['/media', false],
    ['/media?model=photo', true],
    ['/media?model=photo,post', false],
    ['/models/post/documents?fields=title&sort=-title', true],
    ['/models/post/documents?fields=secret', false],
    ['/models/post/documents?where=bad', false],
    [
      '/models/post/documents?where=' +
        encodeURIComponent(
          JSON.stringify({ or: [{ title: { eq: 'a' } }, { secret: { eq: 'b' } }] }),
        ),
      false,
    ],
    ['/models/post/documents?sort=title,-secret', false],
    ['/models/missing/documents', false],
  ]) {
    expect(await allowed(actor, path), path).toBe(ok)
  }
  expect(await allowed(credential('photo', false), '/media?model=photo')).toBe(false)
  expect(await allowed(credential('post', false), '/trash?model=post')).toBe(false)
})

test('publication needs both grants while history requires read and a localized edit requires write', async () => {
  const base = '/models/post/documents/a'
  for (const read of [true, false])
    for (const write of [true, false]) {
      const key = credential('post', read, write)
      expect(await allowed(key, base + '/publish', 'POST', { locale: 'en' })).toBe(read && write)
      expect(await allowed(key, base + '/revisions?locale=en')).toBe(read)
      expect(await allowed(key, base, 'PATCH', update)).toBe(write)
    }
  for (const body of [{}, { data: null }, { data: { unknown: 'x' } }]) {
    expect(await allowed(credential(), base, 'PATCH', body)).toBe(false)
    expect(await allowed(credential(), '/media/photo/a/metadata', 'PATCH', body)).toBe(false)
  }
  expect(
    await allowed(credential(), '/media/photo/a/metadata', 'PATCH', { data: { title: 'Caption' } }),
  ).toBe(true)
})

test('omitted target grants fail closed with the correct remediation for each route', async () => {
  const key = credential()
  key.access.fields = key.access.fields.filter((grant) => grant.model !== 'home')
  for (const [path, reason] of [
    [
      '/media/photo/a/usage',
      'Media usage reads require read grants for every field in every model.',
    ],
    [
      '/models/post/documents/a/dependencies?direction=incoming',
      'This cross-model operation requires read grants for every field.',
    ],
  ]) {
    expect(await policy.authorizeRestricted(request('GET', path), 'GET', key)).toEqual({
      allowed: false,
      reason,
    })
  }
  expect(await allowed(credential(), '/models/removed/documents/a/impact?operation=trash')).toBe(
    false,
  )
})

test('cross-model access matches grants by model even with heterogeneous fields and reordered grants', async () => {
  const subtitle = { ...field, name: 'subtitle', path: 'subtitle' }
  const schema = { models: [model, { ...models[1], fields: [subtitle] }] }
  const scoped = createManagementPolicy(
    { schema },
    (request) => request.json(),
    JSON.parse,
    async () => undefined,
  )
  const key = credential()
  key.access.fields = [
    { model: 'home', fields: [{ path: 'subtitle', read: true, write: false }] },
    key.access.fields[0],
  ]
  const path = '/models/post/documents/a/dependencies?direction=incoming'
  expect(await scoped.authorizeRestricted(request('GET', path), 'GET', key)).toEqual({
    allowed: true,
  })
})

test('human releases require the intersection of full model visibility, editorial writes and publication authority', async () => {
  const permissions = ['documents:read', 'documents:write', 'model.post:read', ...publish]
  const editor = (permissions) => ({
    type: 'user',
    id: 'user:editor',
    permissions,
    superAdmin: false,
  })
  const path = '/content-releases'
  expect(await role('GET', path, permissions)).toBe(true)
  for (const required of permissions)
    expect(
      await role(
        'GET',
        path,
        permissions.filter((grant) => grant !== required),
      ),
      required,
    ).toBe(false)
  expect(policy.releaseScope(editor(permissions))).toEqual([
    { model: 'post', operation: 'publish', revisions: false },
  ])
  const extended = [
    ...permissions,
    'publication:unpublish',
    'model.post:unpublish',
    'revisions:restore',
    'model.home:publish',
  ]
  expect(policy.releaseScope(editor(extended))).toEqual([
    { model: 'post', operation: 'publish', revisions: true },
    { model: 'post', operation: 'unpublish', revisions: true },
  ])
  const guarded = createManagementPolicy(
    { schema: { models: [{ ...model, access: { read: () => true } }] } },
    async () => ({}),
    JSON.parse,
    async () => undefined,
  )
  expect(guarded.releaseScope(editor(extended))).toEqual([])
})

test('schedule lookup uses the stored model even if the request supplies another collection', async () => {
  const scoped = createManagementPolicy(
    { schema: { models } },
    async () => ({}),
    JSON.parse,
    async (id) => (id === 'known' ? 'post' : undefined),
  )
  const check = async (id, permissions) =>
    (
      await scoped.authorizeRoleManagement(
        request('GET', '/publication-schedules/' + id + '?model=home'),
        'GET',
        { type: 'user', id: 'user:editor', permissions, superAdmin: false },
      )
    ).allowed
  const permissions = [
    'publication:schedule-manage',
    'documents:read',
    ...read,
    'field.post.title:write',
  ]
  expect(await check('known', permissions)).toBe(true)
  expect(await check('missing', permissions)).toBe(false)
  expect(
    await check('known', [
      'publication:schedule-manage',
      'documents:read',
      ...home,
      'field.home.title:write',
    ]),
  ).toBe(false)
  expect(await role('GET', '/publication-schedules', permissions)).toBe(false)
})

test('Trash previews require every title field and reject singleton and upload collections', async () => {
  const grants = ['trash:read', ...read]
  expect(await role('GET', '/trash?model=post', grants)).toBe(true)
  for (const permission of grants)
    expect(
      await role(
        'GET',
        '/trash?model=post',
        grants.filter((value) => value !== permission),
      ),
    ).toBe(false)
  for (const name of ['home', 'photo', 'unknown'])
    expect(
      await role('GET', '/trash?model=' + name, [
        'trash:read',
        'model.' + name + ':read',
        'field.' + name + '.title:read',
      ]),
    ).toBe(false)
})

test('bulk asset deletion checks every identity before allowing the batch', async () => {
  const grants = ['media:delete', 'model.photo:delete']
  const photo = { model: 'photo', id: 'one' }
  async function allowed(assets, permissions = grants) {
    const req = new Request('http://localhost/api/admin/media/delete', {
      method: 'POST',
      body: JSON.stringify({ assets }),
    })
    return (
      await policy.authorizeRoleManagement(req, 'POST', {
        type: 'user',
        id: 'user:editor',
        permissions,
        superAdmin: false,
      })
    ).allowed
  }
  expect(await allowed([photo])).toBe(true)
  expect(await allowed([photo], ['media:delete'])).toBe(false)
  expect(await allowed([photo], ['model.photo:delete'])).toBe(false)
  for (const assets of [
    [],
    [photo, null],
    [photo, { model: 'photo' }],
    [photo, { model: 'post', id: 'two' }],
    Array.from({ length: 101 }, (_, index) => ({ ...photo, id: String(index) })),
  ])
    expect(await allowed(assets, [...grants, 'model.post:delete'])).toBe(false)
})

const assetPath = '/models/photo/documents/a'
const variantPath = '/models/post/documents/a/locales'
const localizationPath = '/models/post/documents/a/localization'
const assetWrite = ['media:write', 'model.photo:update', 'field.photo.title:write']
const createVariant = ['model.post:update', 'field.post.title:read', 'field.post.title:write']
const deleteVariant = ['model.post:delete', 'field.post.title:read', 'field.post.title:write']
test.each([
  ['GET', assetPath, media],
  ['PATCH', assetPath, assetWrite, { data: { title: 'Caption' } }],
  ['GET', localizationPath, read],
  [
    'GET',
    localizationPath + '?stage=published',
    [...read, 'publication:publish', 'model.post:publish'],
  ],
  ['POST', variantPath, createVariant, { locale: 'en', data: { title: 'Translation' } }],
  ['DELETE', variantPath + '/en', deleteVariant],
])('human policy requires all applicable grants for %s %s', async (method, path, grants, body) => {
  expect(await role(method, path, grants, body)).toBe(true)
  for (const grant of grants)
    expect(
      await role(
        method,
        path,
        grants.filter((item) => item !== grant),
        body,
      ),
      grant,
    ).toBe(false)
})

test('asset and locale writes reject missing payloads and unauthorized keys even when permitted siblings are present', async () => {
  for (const data of [null, [], { title: 'Allowed', extra: 'Denied' }]) {
    expect(await role('PATCH', assetPath, assetWrite, { data })).toBe(false)
    expect(await role('POST', variantPath, createVariant, { locale: 'en', data })).toBe(false)
  }
  for (const locale of [undefined, 'invalid_locale', false])
    expect(
      await role('POST', variantPath, createVariant, { locale, data: { title: 'Title' } }),
    ).toBe(false)
  expect(await role('GET', localizationPath, ['model.post:read'])).toBe(false)
  expect(await role('GET', '/models/post/documents/a?locale=en&stage=published', read)).toBe(false)
})
