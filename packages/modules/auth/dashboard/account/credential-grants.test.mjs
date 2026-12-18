// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { DashboardClientContext, bootstrapKey } from 'aonida/dashboard/api/dashboard-queries.js'
import { AccessTokens } from './access-tokens.js'
import { ConnectedApplications } from './connected-applications.js'

const prompt = vi.hoisted(() => vi.fn())
vi.mock('aonida/dashboard/components/dashboard-prompt.js', () => ({
  useDashboardPrompt: () => prompt,
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key, i18n: { language: 'en', dir: () => 'ltr' } }),
}))
const title = {
  name: 'title',
  path: 'title',
  type: 'text',
  publicContent: { public: true, filter: true, sort: false, search: false },
}
const home = {
  id: 'home',
  label: 'Home',
  singleton: true,
  contentPublic: true,
  fields: [title, { name: 'internal', path: 'internal', type: 'text' }],
}
const news = { id: 'news', label: 'News', singleton: false, contentPublic: true, fields: [title] }
let root, query
afterEach(async () => {
  await act(async () => root?.unmount())
  query.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  prompt.mockReset()
})
async function show(methods = {}, models = [home], credentials = [], Component = AccessTokens) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = {
    listCredentials: vi.fn(async () => credentials),
    createCredential: vi.fn(async () => ({ secret: 'disclosed-once' })),
    ...methods,
  }
  query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  query.setQueryData(bootstrapKey, { models, locales: ['en', 'pl'] })
  query.setQueryData(['dashboard', 'access', 'credentials'], credentials)
  if (client.listApplications)
    query.setQueryData(['dashboard', 'account', 'applications'], await client.listApplications())
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client: query },
        h(DashboardClientContext.Provider, { value: client }, h(Component)),
      ),
    ),
  )
  return client
}
const named = (key, selector = 'button') =>
  [...document.querySelectorAll(selector)].find((el) => el.textContent.trim() === key)
const click = (element) =>
  act(async () =>
    (typeof element === 'string' ? named('account.tokens.' + element) : element).click(),
  )
const edit = (selector, value) =>
  act(async () => {
    const field = document.querySelector(selector)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
const toggle = (label) => click(named(label, 'label').querySelector('[role=checkbox]'))
async function begin() {
  await click('tabs.publishable')
  await click('create')
  await edit('#token-name', ' Homepage ')
}
test('singleton grants remain reversible and cannot be replaced with collection operations', async () => {
  const client = await show()
  await begin()
  await toggle('singleton')
  expect(named('account.tokens.reviewAccess').disabled).toBe(true)
  expect(named('find', 'label')).toBeUndefined()
  await toggle('singleton')
  await click('reviewAccess')
  expect(client.createCredential).not.toHaveBeenCalled()
  await click('confirmCreate')
  expect(client.createCredential).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'publishable',
      name: 'Homepage',
      contentGrants: [
        {
          model: 'home',
          locales: '*',
          operations: ['singleton'],
          fields: [{ path: 'title', read: true, filter: true, sort: false, search: false }],
        },
      ],
    }),
  )
  expect(document.body.textContent).toContain('disclosed-once')
  expect(
    JSON.stringify(
      query
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain('disclosed-once')
  await click('stored')
  expect(document.body.textContent).not.toContain('disclosed-once')
})
test('field query grants cannot exceed the public model contract', async () => {
  await show()
  await begin()
  for (const name of ['sort', 'search'])
    expect(
      named(name, 'label').querySelector('[role=checkbox]').getAttribute('aria-disabled'),
    ).toBe('true')
  await toggle('read')
  expect(named('account.tokens.reviewAccess').disabled).toBe(true)
})
test('a second model cannot mask an invalid empty operation or locale selection', async () => {
  await show({}, [home, news])
  await begin()
  await toggle('singleton')
  expect(named('account.tokens.reviewAccess').disabled).toBe(true)
  await toggle('singleton')
  await toggle('pl')
  await toggle('en')
  expect(named('account.tokens.reviewAccess').disabled).toBe(true)
})
test('secret scope is reviewed before issue, and removing content read also removes draft access', async () => {
  const client = await show()
  await click('create')
  await edit('#token-name', 'Restricted')
  const check = (id) => click(document.getElementById(id))
  await check('perm-content:draft')
  await check('perm-content:read')
  expect(named('account.tokens.reviewAccess').disabled).toBe(true)
  await check('perm-documents:read')
  await check('locales-all')
  expect(named('account.tokens.reviewAccess').disabled).toBe(true)
  await check('locales-pl')
  await toggle('account.tokens.field.read')
  await click('reviewAccess')
  await click('back')
  expect(client.createCredential).not.toHaveBeenCalled()
  await click('reviewAccess')
  await click('confirmCreate')
  expect(client.createCredential).toHaveBeenCalledWith(
    expect.objectContaining({
      permissions: ['documents:read'],
      locales: ['pl'],
      fieldGrants: [
        {
          model: 'home',
          fields: [
            { path: 'title', read: true, write: false },
            { path: 'internal', read: false, write: false },
          ],
        },
      ],
    }),
  )
})

const credential = {
  id: 'key',
  kind: 'secret',
  name: 'Desk',
  status: 'active',
  permissions: ['documents:read'],
  locales: ['pl'],
  models: ['home'],
  fieldGrants: [{ model: 'home', fields: [{ path: 'title', read: true, write: false }] }],
}
test('editing a restricted secret preserves the field and locale allowlists without issuing another key', async () => {
  const updateCredential = vi.fn()
  const client = await show({ updateCredential }, [home, news], [credential])
  await click('edit')
  await edit('#token-name', 'Renamed')
  await click('reviewAccess')
  await click('save')
  expect(client.createCredential).not.toHaveBeenCalled()
  expect(updateCredential).toHaveBeenCalledWith('key', {
    name: 'Renamed',
    permissions: credential.permissions,
    models: ['home'],
    locales: ['pl'],
    fieldGrants: credential.fieldGrants,
    expiresInDays: null,
  })
})
test('credential rotation and revocation require separate decisions and fetch current grants', async () => {
  const rotateCredential = vi.fn().mockResolvedValue({ secret: 'replacement-value' }),
    revokeCredential = vi.fn()
  const client = await show({ rotateCredential, revokeCredential }, [home], [credential])
  prompt
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
  await click('rotate')
  expect(rotateCredential).not.toHaveBeenCalled()
  await click('rotate')
  expect(rotateCredential).toHaveBeenCalledWith('key')
  expect(document.body.textContent).toContain('replacement-value')
  await click('stored')
  await click('revoke')
  expect(revokeCredential).not.toHaveBeenCalled()
  await click('revoke')
  expect(revokeCredential).toHaveBeenCalledWith('key')
  expect(client.listCredentials).toHaveBeenCalledTimes(3)
})

test('application registration trims redirect lines and refreshes access only after acknowledgement', async () => {
  const registerApplication = vi
    .fn()
    .mockRejectedValueOnce(new Error('private reason'))
    .mockResolvedValue({})
  const listApplications = vi.fn().mockResolvedValue({
    remote: { enabled: true },
    applications: [{ id: 'desk', name: 'Desk', redirectUris: [], grants: [] }],
  })
  const removeApplication = vi.fn().mockResolvedValue(undefined)
  await show(
    { registerApplication, listApplications, removeApplication },
    [],
    [],
    ConnectedApplications,
  )
  await click(named('account.apps.register'))
  await edit('#app-name', ' Client ')
  await edit('#app-uris', ' https://example.test/one \n\nhttps://example.test/two ')
  await click(named('account.apps.registerAction'))
  expect(document.body.textContent).not.toContain('private reason')
  expect(document.querySelector('#app-name').value).toBe(' Client ')
  await click(named('account.apps.registerAction'))
  expect(registerApplication).toHaveBeenLastCalledWith({
    name: 'Client',
    redirectUris: ['https://example.test/one', 'https://example.test/two'],
  })
  expect(document.querySelector('#app-name')).toBeNull()
  prompt.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await click(named('account.apps.remove'))
  expect(removeApplication).not.toHaveBeenCalled()
  await click(named('account.apps.remove'))
  expect(removeApplication).toHaveBeenCalledWith('desk')
})

test('deselected models do not participate in grant validation or submission', async () => {
  const client = await show({}, [home, news])
  await begin()
  await toggle('singleton')
  await click(document.getElementById('models-all'))
  await click(document.getElementById('models-news'))
  await toggle('count')
  await click('reviewAccess')
  await click('confirmCreate')
  expect(client.createCredential).toHaveBeenCalledWith(
    expect.objectContaining({
      models: ['news'],
      contentGrants: [
        expect.objectContaining({ model: 'news', operations: ['find', 'findOne', 'findById'] }),
      ],
    }),
  )
})
