import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vite-plus/test'
import { Ajv2020 } from 'ajv/dist/2020.js'
import schema from '@apidevtools/openapi-schemas/schemas/v3.1/schema.json'
import { actorOperationContext, createExecutionScope } from 'aonida/internal'
import { managementOperations } from 'aonida/contracts/management'
import { createAdminAPI } from './admin-api.js'
import { managementOpenApi } from './management-openapi.js'

const prefix = '/api/admin/management/v1'
const spec = JSON.parse(JSON.stringify(managementOpenApi()))
// Ajv resolves nested dynamic anchors against the enclosing Parameter or Response.
// Bind OpenAPI's sole schema extension point to the project's fixed 2020-12 dialect.
const structuralSchema = JSON.parse(JSON.stringify(schema), (_, node) =>
  node?.$dynamicRef === '#meta' ? { $ref: 'https://json-schema.org/draft/2020-12/schema' } : node,
)
const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(structuralSchema)

function check(document) {
  // Resolve only the local JSON Pointer subset emitted by the generator.
  JSON.stringify(document, (key, value) => {
    if (key === '$ref') {
      if (typeof value !== 'string' || !value.startsWith('#/'))
        throw Error('Unsupported reference ' + value)
      let target = document
      for (const token of decodeURIComponent(value.slice(2)).split('/')) {
        const name = token.replaceAll('~1', '/').replaceAll('~0', '~')
        if (/~(?![01])/.test(token) || !target || !Object.hasOwn(target, name))
          throw Error('Unresolved ' + value)
        target = target[name]
      }
    }
    return value
  })
  if (!validate(document)) throw Error(JSON.stringify(validate.errors.slice(0, 3)))
  const ids = new Set()
  for (const path of Object.values(document.paths)) {
    for (const { operationId } of Object.values(path)) {
      if (!operationId || ids.has(operationId)) throw Error('Invalid operationId ' + operationId)
      ids.add(operationId)
    }
  }
  expect(ids).toEqual(new Set([...managementOperations.map((op) => op.id), 'headMediaFile']))
  expect(ids.size).toBe(managementOperations.length + 1)
  expect(document.paths[prefix + '/media/{model}/{id}/retirement'].get['x-mutates']).toBe(false)
  expect(document.paths[prefix + '/media/{model}/{id}/retirement/revalidate'].post['x-mutates']).toBe(false)
  expect(document.paths[prefix + '/media/{model}/{id}/retirement/confirm'].post['x-mutates']).toBe(false)
  expect(document.components.schemas.MediaRetirementReview.required).not.toContain('expectedSourceVersion')
  for (const op of managementOperations) {
    const route = document.paths[prefix + op.path][op.method]
    expect(route.operationId).toBe(op.id)
    const success = route.responses[op.status ?? 200]
    if (op.response !== 'binary')
      expect(success.content['application/json'].schema.$ref).toBe(
        '#/components/schemas/' + op.response,
      )
  }
}

test('Management OpenAPI is complete, deterministic and matches the tracked document', () => {
  check(spec)
  const snapshot = readFileSync(
    new URL('../../../../docs/management-openapi.json', import.meta.url),
    'utf8',
  )
  expect(JSON.stringify(managementOpenApi(), null, 2) + '\n').toBe(snapshot)
  expect(JSON.stringify(spec, null, 2) + '\n').toBe(snapshot)
})

test('broken nested references, external references, duplicate IDs and invalid structures fail locally', () => {
  for (const ref of ['#/components/schemas/Missing', 'https://example.invalid/schema']) {
    const copy = structuredClone(spec)
    copy.components.schemas.AccessTeamListResponse.properties.results.items.$ref = ref
    expect(() => check(copy)).toThrow(/Unresolved|Unsupported/)
  }
  const copy = structuredClone(spec)
  copy.paths[prefix + '/account/profile'].get.operationId = 'updateOwnProfile'
  expect(() => check(copy)).toThrow(/operationId/)
  expect(() => check({ ...spec, paths: [] })).toThrow(/paths/)
})

const profile = {
  userId: 'u',
  name: 'A B',
  firstName: 'A',
  lastName: 'B',
  email: 'a@example.test',
  profile: {},
  version: 1,
}
const role = {
  id: 'r',
  name: 'Editor',
  description: '',
  version: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
  permissions: [],
}
const { permissions, ...common } = role
const team = { ...common, id: 't', memberCount: 2 }
const teamPage = { results: [team], pagination: { mode: 'page', page: 1, limit: 20,
  range: { from: 1, to: 1 }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } } }

function fixture(type = 'user') {
  const user = { ...profile, superAdmin: true, permissions, roles: [role] }
  const accessManagement = {
    getOwnProfile: vi.fn(async () => user),
    updateOwnProfile: vi.fn(async () => ({ ...user, version: 2 })),
    listRoleTeams: vi.fn(async () => structuredClone(teamPage)),
    listTeamRoles: vi.fn(async () => [role]),
    listAssignableTeamRoles: vi.fn(async () => [role]),
    changeTeamRoles: vi.fn(),
  }
  const actor = {
    ...user,
    type,
    id: 'u',
    access: { permissions: ['teams:read', 'teams:write'], models: '*', locales: '*' },
  }
  const execution = createExecutionScope()
  const api = createAdminAPI(
    {
      execution,
      accessManagement,
      logger: () => {},
      config: {},
      modules: { ordered: [] },
      schema: { models: [] },
    },
    {
      authentication: { actor: async () => ({ status: 'ok', actor, setCookies: [] }) },
      production: false,
      allowLocalMutations: true,
      runRequest: (actor, source, work) =>
        execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor)),
    },
  )
  const request = (path, body) =>
    api.request('http://localhost' + prefix + path, {
      headers: {
        host: 'localhost',
        origin: 'http://localhost',
        'content-type': 'application/json',
      },
      ...(body && { method: 'PUT', body: JSON.stringify(body) }),
    })
  return { request, accessManagement }
}

const cases = [
  ['/account/profile', undefined, 'AccountProfileResponse', { profile }],
  [
    '/account/profile',
    { expectedVersion: 1, firstName: 'A', lastName: 'B', profile: {} },
    'AccountProfileResponse',
    { profile: { ...profile, version: 2 } },
  ],
  [
    '/access/roles/r/teams?q=Ed',
    undefined,
    'AccessRoleTeamsResponse',
    teamPage,
  ],
  ['/access/teams/t/roles', undefined, 'AccessTeamRolesResponse', { teamId: 't', roles: [role] }],
  [
    '/access/teams/t/roles',
    { addRoleIds: ['r'], removeRoleIds: [] },
    'AccessTeamRolesChangeResponse',
    { teamId: 't', updated: true },
  ],
  ['/access/team-role-options', undefined, 'AccessAssignableTeamRolesResponse', { roles: [role] }],
]
test('served specification and access responses match the declared contract', async () => {
  const { request } = fixture()
  expect(await (await request('/openapi.json')).json()).toEqual(spec)
  const ajv = new Ajv2020({ strict: false, validateFormats: false })
  for (const [path, body, name, expected] of cases) {
    const response = await request(path, body)
    const result = await response.json()
    expect(result).toEqual({ contractVersion: 1, ...expected })
    const accepts = ajv.compile({
      components: spec.components,
      $ref: '#/components/schemas/' + name,
    })
    expect(accepts(result)).toBe(true)
    expect(accepts({ ...result, contractVersion: 2 })).toBe(false)
  }
})

test.each(['machine', 'delegated'])(
  '%s cannot invoke human-only access operations',
  async (type) => {
    const { request, accessManagement } = fixture(type)
    for (const [path, body] of cases) {
      if (path.startsWith('/access/roles/') || (!body && path.endsWith('/roles'))) continue
      expect((await request(path, body)).status).toBe(403)
    }
    for (const handler of Object.values(accessManagement)) expect(handler).not.toHaveBeenCalled()
  },
)

test.each(['inactive', 'missing', 'expired', 'unavailable', 'promoted'])(
  'a %s role session cannot reach account services',
  async (state) => {
    const getOwnProfile = vi.fn()
    // The primary check already refused administrative access. A promotion between the
    // two lookups must not turn a role-only fallback into an administrator session.
    const resolveUser = vi.fn(async () => {
      if (state === 'promoted')
        return { status: 'active', superAdmin: true, permissions: [], roles: [] }
      return state === 'inactive' ? { status: 'inactive' } : null
    })
    const runRequest = vi.fn()
    const unavailable = state === 'expired' || state === 'unavailable'
    const api = createAdminAPI(
      {
        execution: createExecutionScope(),
        logger: () => {},
        config: {},
        modules: { ordered: [] },
        schema: { models: [] },
        accessManagement: { resolveUser, getOwnProfile },
      },
      {
        authentication: {
          actor: async () => ({ status: 'forbidden' }),
          sessionIdentity: async () =>
            unavailable
              ? { status: state === 'expired' ? 'unauthenticated' : 'unavailable' }
              : {
                  status: 'ok',
                  user: { id: 'u', name: 'Sam', email: 'sam@example.test' },
                  setCookies: ['refresh=private'],
                },
        },
        production: false,
        runRequest,
      },
    )
    for (const path of [
      prefix + '/account/profile',
      prefix + '/access/team-role-options',
      '/api/admin/notifications',
      '/api/admin/perspectives/notes',
    ]) {
      const response = await api.request('http://localhost' + path, {
        headers: { host: 'localhost' },
      })
      expect(response.status).toBe(403)
      expect(response.headers.has('set-cookie')).toBe(false)
      expect((await response.json()).error.code).toBe('FORBIDDEN')
    }
    expect(resolveUser).toHaveBeenCalledTimes(unavailable ? 0 : 4)
    expect(runRequest).not.toHaveBeenCalled()
    expect(getOwnProfile).not.toHaveBeenCalled()
  },
)

test('field-restricted inspection is denied before cross-model data is loaded', async () => {
  const inspectDependencies = vi.fn()
  const previewImpact = vi.fn()
  const execution = createExecutionScope()
  const actor = {
    type: 'machine',
    kind: 'secret',
    id: 'key:test',
    access: {
      permissions: ['references:read'],
      models: '*',
      locales: '*',
      fields: [{ model: 'post', fields: [{ path: 'title', read: true, write: false }] }],
    },
  }
  const api = createAdminAPI(
    {
      execution,
      logger: () => {},
      config: {},
      modules: { ordered: [] },
      api: { inspectDependencies, previewImpact },
      schema: {
        models: ['post', 'author'].map((id) => ({
          id,
          fields: [{ name: 'title', path: 'title', type: 'text' }],
        })),
      },
    },
    {
      authentication: { actor: async () => ({ status: 'ok', actor, setCookies: [] }) },
      production: false,
      runRequest: (actor, source, work) =>
        execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor)),
    },
  )
  for (const suffix of ['dependencies?direction=incoming', 'impact?operation=trash']) {
    const response = await api.request(
      'http://localhost' + prefix + '/models/post/documents/a/' + suffix,
      { headers: { host: 'localhost' } },
    )
    expect(response.status).toBe(403)
  }
  expect(inspectDependencies).not.toHaveBeenCalled()
  expect(previewImpact).not.toHaveBeenCalled()
})

test('registered Management schemas describe the wire envelope without server metadata', async () => {
  const { ModuleRegistry } = await import('../models/registry.js')
  const { z } = await import('zod')
  const item = {
    kind: 'mutation', name: 'stock.reserve', management: true, idempotent: true, authorizeReplay: () => true,
    access: { permission: 'human' }, rateLimit: { limit: 5, window: 10 },
    input: z.strictObject({ quantity: z.string().transform(Number) }).meta({ internal: 'private-value' }),
    output: z.object({ id: z.string() }), run: () => ({ id: 'one' }),
  }
  const register = (...operations) => new ModuleRegistry([{ name: 'stock', operations }])
  expect(() => register(item, item)).toThrow(/registered more than once/)
  for (const output of [undefined, z.unknown(), z.object({ data: z.any() }), z.looseObject({ id: z.string() })])
    expect(() => register({ ...item, output })).toThrow()
  const registry = register(item, { ...item, name: 'stock.hidden', management: false })
  const document = JSON.parse(JSON.stringify(managementOpenApi(registry.management)))
  expect(JSON.stringify(document)).not.toContain('private-value')
  expect(document.paths[prefix + '/operations/stock.hidden']).toBeUndefined()
  const { post } = document.paths[prefix + '/operations/stock.reserve']
  expect(post.security).toEqual([{ sessionCookie: [] }])
  expect(post.parameters[0]).toMatchObject({ name: 'Idempotency-Key', required: true })
  expect(post.responses[429].headers['Retry-After']).toBeDefined()
  expect(post['x-rate-limit']).toEqual({ limit: 5, windowSeconds: 10 })
  const ajv = new Ajv2020({ strict: false })
  const accept = ajv.compile(post.requestBody.content['application/json'].schema)
  expect(accept({ contractVersion: 1, input: { quantity: '2' } })).toBe(true)
  expect(accept({ contractVersion: 1, input: { quantity: 2 } })).toBe(false)
  expect(accept({ input: { quantity: '2' } })).toBe(false)
  expect(accept({ contractVersion: 1, input: { quantity: '2' }, actor: 'admin' })).toBe(false)
  const result = ajv.compile(post.responses[200].content['application/json'].schema)
  expect(result({ contractVersion: 1, result: { id: 'one' } })).toBe(true)
  const changed = models => result({ contractVersion: 1, result: { id: 'one' }, changes: { models, overflow: false } })
  expect(changed(['stock'])).toBe(true)
  expect(changed(['stock', 'stock'])).toBe(false)
  expect(changed(Array.from({ length: 65 }, (_, i) => 'm' + i))).toBe(false)
  expect(result({ contractVersion: 1, result: { id: 'one', extra: true } })).toBe(false)
  if (!validate(document)) throw Error(JSON.stringify(validate.errors.slice(0, 3)))
})

test('Management generation shares wire names, pagination and exposure with OpenAPI', async () => {
  const { managementContracts, managementClientSource } = await import('../application/management-source.js')
  const { ModuleRegistry } = await import('../models/registry.js')
  const { z } = await import('zod')
  const list = {
    kind: 'query', name: 'stock.list', management: true,
    access: { permission: 'private-grant', additionalPermissions: ['private-grant-2'] },
    input: z.strictObject({
      quantity: z.string().transform(Number).describe('private-hint'), archived: z.boolean().optional(),
      pagination: z.object({ page: z.number().int() }),
    }),
    output: z.object({
      results: z.array(z.object({ units: z.number() })),
      pagination: z.object({ mode: z.literal('page'), nav: z.object({ pages: z.object({ next: z.number().nullable() }) }) }),
    }),
    run: () => { throw Error('private-code') },
  }
  const save = { ...list, name: 'stock.save', kind: 'mutation', idempotent: true, authorizeReplay: () => true }
  const hidden = { ...list, management: false, name: 'stock.hidden' }
  const register = (...operations) => new ModuleRegistry([{ name: 'stock', operations }], [{ name: 'disabled', operations: [{ ...list, name: 'disabled.list' }] }])
  const choices = register({ ...save, input: z.strictObject({
    delivery: z.enum(['courier', 'collection']).describe('private-hint'),
    priority: z.enum(['normal', 'urgent']).optional(),
  }) })
  const generated = managementClientSource(choices)
  expect(generated.javascript).not.toContain('private-hint')
  const descriptors = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(generated.javascript))
  expect(descriptors.operations['stock.save'].fields).toEqual([
    { name: 'delivery', type: 'string', required: true, choices: ['courier', 'collection'] },
    { name: 'priority', type: 'string', required: false, choices: ['normal', 'urgent'] },
  ])
  const shipment = register({ ...save, input: z.strictObject({
    packages: z.number().int().min(1).max(100),
    date: z.iso.date(),
    carrier: z.strictObject({ reference: z.string().min(4).max(32).describe('private-reference') }),
  }) })
  expect(managementContracts(shipment)[0].fields).toEqual([
    { name: 'packages', type: 'number', required: true, min: 1, max: 100, step: 1 },
    { name: 'date', type: 'string', required: true, format: 'date' },
    { name: 'carrier', type: 'object', required: true, fields: [
      { name: 'reference', type: 'string', required: true, minLength: 4, maxLength: 32 },
    ] },
  ])
  expect(managementClientSource(shipment).javascript).not.toContain('private-reference')
  const unsupported = register({ ...save, input: z.strictObject({
    carrier: z.strictObject({ routes: z.array(z.string()).describe('private-routes') }),
    customs: z.strictObject({ codes: z.array(z.string()) }).optional(),
    parcel: z.strictObject({ extra: z.strictObject({ tags: z.array(z.string()) }).optional() }),
    items: z.array(z.string()),
    notes: z.array(z.string()).optional(),
  }) })
  expect(managementContracts(unsupported)[0].unsupportedRequired).toEqual([
    { path: 'carrier.routes', optionalParents: [] },
    { path: 'customs.codes', optionalParents: ['customs'] },
    { path: 'parcel.extra.tags', optionalParents: ['parcel.extra'] },
    { path: 'parcel', optionalParents: [] },
    { path: 'items', optionalParents: [] },
  ])
  expect(managementClientSource(unsupported).javascript).not.toContain('private-routes')
  const collision = register({ ...save, input: z.strictObject({
    carrier: z.strictObject({ routes: z.array(z.string()) }),
    'carrier.routes': z.array(z.string()),
    '': z.array(z.string()),
  }) })
  expect(managementContracts(collision)[0].unsupportedRequired).toEqual([
    { path: 'carrier.routes', optionalParents: [] },
    { path: '["carrier.routes"]', segments: ['carrier.routes'], optionalParents: [] },
    { path: '[""]', segments: [''], optionalParents: [] },
  ])
  const registry = register(save, list, hidden)
  const contracts = managementContracts(registry)
  expect(contracts.map(item => item.name)).toEqual(['stock.list', 'stock.save'])
  expect(contracts[0]).toMatchObject({
    owner: 'stock', kind: 'query', pagination: 'page',
    fields: [{ name: 'quantity', type: 'string', required: true }, { name: 'archived', type: 'boolean', required: false }],
  })
  expect(contracts[0].inputType).toContain('"quantity": string')
  expect(contracts[0].outputType).toContain('"results": Array<{ "units": number }>')
  expect(contracts[1].pagination).toBeUndefined()
  const source = managementClientSource(registry)
  expect(source).toEqual(managementClientSource(register(list, hidden, save)))
  const document = managementOpenApi(registry.management)
  const query = document.paths[prefix + '/operations/stock.list'].post
  expect(query).toMatchObject({ 'x-mutates': false, 'x-operation-kind': 'query', 'x-pagination': 'page' })
  expect(JSON.stringify([source, query])).not.toMatch(/private-|stock.hidden|disabled.list/)
  const { operations } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(source.javascript))
  const execute = vi.fn().mockResolvedValue({ results: [] })
  const input = { quantity: '3', pagination: { page: 1 } }
  const options = { signal: new AbortController().signal }
  expect(await operations['stock.list'].execute({ execute }, input, options)).toEqual({ results: [] })
  expect(execute).toHaveBeenCalledWith('stock.list', input, options)
  expect(source.declarations.split('\n').filter(line => line.includes('onChanges'))).toEqual([
    expect.stringContaining('stock.save'),
  ])
  expect(source.declarations).toContain('options: { idempotencyKey: string')
})

test('a configured API base moves Management paths and sign-in references together', () => {
  const document = managementOpenApi(undefined, '/backend')
  expect(document.paths['/backend/admin/management/v1/openapi.json']).toBeDefined()
  expect(document.paths['/api/admin/management/v1/openapi.json']).toBeUndefined()
  expect(document.info.description).toContain('/backend/auth/sign-in/email')
})
