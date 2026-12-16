import { expect, test } from 'vite-plus/test'
import { managementOperations } from 'aonida/contracts/management'
import { createManagementPolicy } from './management-policy.js'

const field = { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: true }
const model = {
  id: 'post',
  fields: [field],
  publishing: true,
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
    publishing: false,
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
  ['GET', '/media?models=photo', media],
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
  for (const path of [
    '/models/home/singleton',
    '/models/home/singleton?locale=fr',
    '/models/post/singleton?locale=pl',
    '/models/post/documents?locale=fr',
    '/models/home/documents?locale=pl',
    '/models/post/documents/a/impact?operation=purge',
    '/media',
    '/media?models=photo,photo',
    '/media?models=photo,post',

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
