import { expect, test } from 'vite-plus/test'
import type { CompiledField, AppServices } from 'aonida/internal'
import { createExecutionScope, actorOperationContext } from 'aonida/internal'
import { createAdminAPI } from './admin-api.js'

const reviewer: CompiledField = {
  name: 'reviewer', path: 'reviewer', type: 'userReference', dataType: 'string', localized: false,
  required: false, unique: false, trackChanges: true, nativeUserDirectory: true,
}

function fixture(permissions: readonly string[]) {
  const runtime = {
    execution: createExecutionScope(),
    logger: () => {},
    config: { dashboard: {} },
    modules: { ordered: [] },
    schema: { models: [{ id: 'notes', fields: [reviewer], singleton: false, upload: false, hierarchy: false, localization: 'none' }] },
    accessManagement: {
      resolveUser: async () => ({ status: 'active', superAdmin: false, permissions, roles: [] }),
      lookupActiveUsers: async () => [{ id: 'identity-1', name: 'Ada Lovelace', email: 'private@example.test' }],
    },
  } as unknown as AppServices
  const authentication = {
    actor: async () => ({ status: 'forbidden' }),
    sessionIdentity: async () => ({ status: 'ok', user: { id: 'editor-1', name: 'Editor', email: 'editor@example.test' }, setCookies: [] }),
  }
  return createAdminAPI(runtime, {
    authentication: authentication as never, production: false,
    runRequest: (actor, source, work) => actor
      ? runtime.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
      : Promise.reject(new Error('Fixture request has no authenticated actor.')),
  })
}

test('native identity lookup requires model and field write grants and returns no private identity data', async () => {
  const url = 'http://localhost/api/admin/management/v1/identity-directory/users?model=notes&field=reviewer'
  const denied = await fixture(['model.notes:create']).request(new Request(url, { headers: { host: 'localhost' } }))
  expect(denied.status).toBe(403)

  const allowed = await fixture(['model.notes:create', 'field.notes.reviewer:write']).request(new Request(url, { headers: { host: 'localhost' } }))
  expect(allowed.status).toBe(200)
  const body = await allowed.text()
  expect(JSON.parse(body)).toEqual({ contractVersion: 1, users: [{ id: 'identity-1', name: 'Ada Lovelace' }] })
  expect(body).not.toContain('private@example.test')
})
