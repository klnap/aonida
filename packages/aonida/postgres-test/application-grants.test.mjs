import { expect, test, vi } from 'vite-plus/test'
import { migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { createAuthentication } from '../../modules/auth/authentication.js'

// Provider verdicts are isolated. Aonida owns grant persistence and live validation.
const createOAuthClient = vi.fn()
const oauth2Consent = vi.fn()
const handler = vi.fn()
const verify = vi.fn()
let claims
vi.mock('../../modules/auth/development-oauth.js', async importOriginal => {
  const { developmentOAuth } = await importOriginal()
  return { developmentOAuth: () => ({
    ...developmentOAuth(),
    betterAuth: () => ({ api: { oauth2Consent, createOAuthClient }, handler }),
    verifyOAuthQueryParams: (...args) => verify(...args),
    mcp: () => ({}),
    requireMcpAuth: (_auth, accept) => (request) => accept(request, claims),
  }) }
})
const baseURL = 'https://editor.example.test'
const resource = baseURL + '/mcp'
const callback = 'https://app.example.test/return'
const administrator = { type: 'user', id: 'user:owner', superAdmin: true }
const oauthQuery = new URLSearchParams({
  client_id: 'reader',
  resource,
  scope: 'documents:read documents:write offline_access',
}).toString()
const decision = {
  oauthQuery,
  accept: true,
  permissions: ['documents:read', 'documents:write'],
  models: ['articles'],
  locales: ['pl'],
  offlineAccess: true,
}

function grantTest(name, exercise, apiPath = '/api') {
  test(
    name,
    () =>
      withDatabase(async (url, sql) => {
        await migrate({ url, folder: playgroundMigrations })
        await sql`INSERT INTO public."user" (id,name,email,"emailVerified") VALUES ('owner','Owner','owner@example.test',true)`
        await sql`INSERT INTO public.cms_administrators (user_id,origin) VALUES ('owner','first-administrator')`
        await sql`INSERT INTO public.cms_users (user_id,first_name,last_name) VALUES ('owner','Owner','Example')`
        await sql`INSERT INTO public."oauthClient" (id,"clientId",name,"redirectUris","createdAt") VALUES ('client','reader','Reader','["https://app.example.test/return","https://app.example.test/again"]'::jsonb,now())`
        verify.mockReset().mockResolvedValue(true)
        createOAuthClient.mockReset()
        oauth2Consent.mockReset().mockResolvedValue({ url: callback })
        handler.mockReset().mockImplementation(async () => new Response('ok'))
        claims = { azp: 'reader', sub: 'owner', scope: 'documents:read documents:write' }
        const auth = createAuthentication({
          baseURL,
          databaseUrl: url,
          apiPath,
          production: false,
          secret: crypto.randomUUID(),
          trustedOrigins: [baseURL],
          logger: () => {},
          remote: { resource, permissions: ['documents:read', 'schema:read'] },
        })
        const remote = auth.remote
        const decide = (patch = {}) =>
          remote.decideAuthorization(new Headers(), administrator, { ...decision, ...patch })
        const stored = () =>
          sql`SELECT permissions,models,locales,"offlineAccess" FROM public.mcp_grant WHERE "clientId"='reader' AND "userId"='owner'`
        const consent = () =>
          sql`INSERT INTO public."oauthConsent" (id,"clientId","userId",scopes,"createdAt","updatedAt") VALUES ('consent','reader','owner','["documents:read"]'::jsonb,now(),now())`
        const accept = vi.fn(async () => new Response('accepted'))
        const protect = () => remote.protect(new Request(resource), accept)
        try {
          await exercise({ auth, remote, sql, decide, stored, consent, protect, accept })
        } finally {
          await auth.close()
        }
      }),
    60000,
  )
}

grantTest(
  'approval intersects installation and request scopes and lists only consented grants',
  async ({ remote, decide, stored, consent }) => {
    expect(await remote.describeAuthorization(oauthQuery)).toMatchObject({
      requested: ['documents:read'],
      redirectHosts: ['app.example.test'],
      offlineAccess: true,
    })
    expect(await decide()).toEqual({ url: callback })
    expect(oauth2Consent.mock.calls[0][0].body).toEqual({
      accept: true,
      scope: 'documents:read offline_access',
      oauth_query: oauthQuery,
    })
    const expected = {
      permissions: ['documents:read'],
      models: ['articles'],
      locales: ['pl'],
      offlineAccess: true,
    }
    expect(await stored()).toEqual([expected])
    expect(await remote.listApplications()).toMatchObject([{ id: 'reader', grants: [] }])
    await consent()
    expect(await remote.listApplications()).toMatchObject([
      { id: 'reader', grants: [{ ...expected, administrator: { id: 'owner' } }] },
    ])
  },
)

grantTest(
  'a refused or invalid decision never creates local authority',
  async ({ remote, decide, stored, sql }) => {
    await decide({ accept: false })
    expect(oauth2Consent.mock.calls[0][0].body).toEqual({ accept: false, oauth_query: oauthQuery })
    await expect(decide({ permissions: ['schema:read'] })).rejects.toThrow(/requested permission/)
    verify.mockResolvedValueOnce(false)
    await expect(decide()).rejects.toThrow(/no longer valid/)
    expect(await remote.describeAuthorization('x'.repeat(8193))).toBeUndefined()
    await sql`UPDATE public."oauthClient" SET disabled=true`
    await expect(decide()).rejects.toThrow(/no longer valid/)
    expect(oauth2Consent).toHaveBeenCalledTimes(1)
    expect(await stored()).toEqual([])
  },
)

grantTest(
  'provider rejection removes a first grant and restores the former bounds on later failure',
  async ({ decide, stored }) => {
    oauth2Consent.mockRejectedValueOnce(new Error('offline'))
    await expect(decide()).rejects.toThrow('offline')
    expect(await stored()).toEqual([])
    await decide({ offlineAccess: false })
    const before = await stored()
    expect(before).toHaveLength(1)
    oauth2Consent.mockResolvedValueOnce({})
    await expect(decide({ models: '*', locales: '*' })).rejects.toThrow(/could not be completed/)
    expect(await stored()).toEqual(before)
  },
)

grantTest(
  'a delegated actor can narrow but cannot acquire newly added model or locale grants',
  async ({ auth, decide, consent, protect, accept, sql }) => {
    await decide({ models: ['articles', 'news'], locales: ['pl', 'en'] })
    await consent()
    expect((await protect()).status).toBe(200)
    const actor = accept.mock.calls[0][0]
    expect(auth.isTrustedActor(actor)).toBe(true)
    expect(actor.access.permissions).toEqual(['documents:read'])
    await sql`UPDATE public.mcp_grant SET models='["news","pages"]',locales='["de","pl"]',permissions='["documents:read","schema:read"]'`
    const current = await auth.currentActor(actor)
    expect(current.access).toEqual({
      permissions: ['documents:read'],
      models: ['news'],
      locales: ['pl'],
    })
    await sql`UPDATE public.mcp_grant SET models='"*"',locales='"*"'`
    expect((await auth.currentActor(current)).access).toEqual(current.access)
    await sql`DELETE FROM public."oauthConsent"`
    expect(await auth.currentActor(actor)).toBeUndefined()
    expect((await protect()).status).toBe(401)
    expect(accept).toHaveBeenCalledTimes(1)
  },
)

grantTest(
  'missing consent, inactive issuers and deleted clients prevent delegated execution',
  async ({ remote, sql, decide, stored, consent, protect, accept }) => {
    await decide()
    const missing = await protect()
    expect(missing.status).toBe(401)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(missing.headers.get('www-authenticate')).toContain('invalid_token')
    await consent()
    await sql`UPDATE public.cms_users SET status='inactive'`
    expect((await protect()).status).toBe(401)
    await sql`UPDATE public.cms_users SET status='active'`
    claims.scope = ['schema:read']
    expect((await protect()).status).toBe(403)
    claims.scope = ['documents:read']
    await sql`DELETE FROM public.cms_administrators`
    expect((await protect()).status).toBe(403)
    expect(await remote.removeApplication('reader')).toBe(true)
    expect(await remote.removeApplication('reader')).toBe(false)
    expect(await stored()).toEqual([])
    expect(await sql`SELECT id FROM public."oauthConsent"`).toHaveLength(0)
    expect((await protect()).status).toBe(401)
    expect(accept).not.toHaveBeenCalled()
  },
)

grantTest(
  'custom issuer paths reach the OAuth provider without exposing additional routes',
  async ({ auth, remote }) => {
    expect(remote.discoveryPaths).toContain('/.well-known/oauth-authorization-server/backend/auth')
    const request = new Request(baseURL + '/api/auth/oauth2/authorize?state=fixture')
    expect((await auth.handle(request, '127.0.0.1')).status).toBe(200)
    const issuer = new URL(handler.mock.calls[0][0].url)
    expect(issuer.pathname).toBe('/backend/auth/oauth2/authorize')
    expect(issuer.searchParams.get('state')).toBe('fixture')
    expect(issuer.searchParams.get('prompt')).toBe('consent')
    expect((await auth.handle(new Request(baseURL + '/api/auth/private'), '127.0.0.1')).status).toBe(404)
    expect(handler).toHaveBeenCalledTimes(1)
  },
  '/backend',
)

grantTest(
  'authorization always requires a fresh consent prompt and discovery stays read-only',
  async ({ auth, remote }) => {
    const authorize = (prompt) =>
      auth.handle(new Request(baseURL + '/api/auth/oauth2/authorize?' + prompt), '127.0.0.1')
    for (const query of ['prompt=none', 'prompt=login&prompt=consent']) {
      const response = await authorize(query)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'interaction_required' })
    }
    expect(handler).not.toHaveBeenCalled()
    expect((await authorize('prompt=login')).headers.get('cache-control')).toBe('no-store')
    expect(new URL(handler.mock.calls[0][0].url).searchParams.get('prompt')).toBe('login consent')
    for (const path of remote.discoveryPaths) {
      for (const method of ['GET', 'HEAD', 'POST'])
        expect((await remote.discovery(new Request(baseURL + path, { method }))).status).toBe(
          method === 'POST' ? 404 : 200,
        )
    }
    expect((await remote.discovery(new Request(resource))).status).toBe(404)
    expect(handler).toHaveBeenCalledTimes(5)
  },
)

grantTest(
  'concurrent decisions fail closed and can be retried after provider rollback',
  async ({ decide, stored }) => {
    const waiting = Promise.withResolvers()
    const failed = Promise.withResolvers()
    oauth2Consent.mockImplementationOnce(() => {
      waiting.resolve()
      return failed.promise
    })
    const first = decide({ models: ['old'] })
    const rejected = expect(first).rejects.toThrow('first failed')
    await waiting.promise
    try {
      await expect(decide({ models: ['new'] })).rejects.toThrow(/in progress/)
      expect(oauth2Consent).toHaveBeenCalledTimes(1)
      expect(await stored()).toEqual([])
    } finally {
      failed.reject(new Error('first failed'))
      await rejected
    }
    expect(await stored()).toEqual([])
    await decide({ models: ['new'], locales: ['en'], offlineAccess: false })
    expect(await stored()).toEqual([
      { models: ['new'], locales: ['en'], permissions: ['documents:read'], offlineAccess: false },
    ])
  },
)

grantTest(
  'a pending decision cannot widen access for an existing token',
  async ({ decide, consent, protect, accept }) => {
    await decide()
    await consent()
    const waiting = Promise.withResolvers()
    const failed = Promise.withResolvers()
    oauth2Consent.mockImplementationOnce(() => {
      waiting.resolve()
      return failed.promise
    })
    const rejected = expect(decide({ models: '*', locales: '*' })).rejects.toThrow('offline')
    await waiting.promise
    try {
      expect((await protect()).status).toBe(200)
      expect(accept.mock.calls[0][0].access).toMatchObject({
        models: ['articles'],
        locales: ['pl'],
      })
    } finally {
      failed.reject(new Error('offline'))
      await rejected
    }
  },
)

grantTest(
  'a provider write followed by a lost response cannot reinstate broader access',
  async ({ decide, stored, consent, sql }) => {
    await decide({ models: '*', locales: '*' })
    await consent()
    oauth2Consent.mockImplementationOnce(async () => {
      await sql`UPDATE public."oauthConsent" SET "updatedAt"=clock_timestamp()`
      throw new Error('response lost')
    })
    await expect(decide({ offlineAccess: false })).rejects.toThrow('response lost')
    expect(await stored()).toEqual([
      {
        models: ['articles'],
        locales: ['pl'],
        permissions: ['documents:read'],
        offlineAccess: false,
      },
    ])
  },
)

grantTest(
  'a failed final grant write leaves only the intersection accessible and retry completes it',
  async ({ decide, stored, consent, sql }) => {
    await decide({ models: ['articles', 'news'], locales: ['en', 'pl'] })
    await consent()
    const next = { models: ['articles', 'pages'], locales: ['de', 'pl'] }
    oauth2Consent.mockImplementationOnce(async () => {
      await sql`ALTER TABLE public.mcp_grant ADD CONSTRAINT reject_final CHECK (NOT (models ? 'pages'))`
      return { url: callback }
    })
    await expect(decide(next)).rejects.toThrow(/reject_final/)
    expect(await stored()).toMatchObject([{ models: ['articles'], locales: ['pl'] }])
    await sql`ALTER TABLE public.mcp_grant DROP CONSTRAINT reject_final`
    expect(await decide(next)).toEqual({ url: callback })
    expect(await stored()).toMatchObject([next])
  },
)

grantTest(
  'invalid application registrations never reach the provider or create grants',
  async ({ remote, stored, sql }) => {
    const register = (redirectUris, name = 'Reader') =>
      remote.registerApplication(new Headers(), { redirectUris, name })
    for (const uri of [
      'relative',
      'http://example.test/',
      'https://user@example.test',
      'https://example.test/#return',
      'file:///tmp/return',
    ]) {
      await expect(register([callback, uri])).rejects.toThrow(RangeError)
    }
    for (const name of ['  ', 'x'.repeat(65)])
      await expect(register([callback], name)).rejects.toThrow(RangeError)
    for (const urls of [[], Array(6).fill(callback)])
      await expect(register(urls)).rejects.toThrow(RangeError)
    await sql`INSERT INTO public."oauthClient" (id,"clientId",name,"redirectUris","createdAt") SELECT 'app'||n,'app'||n,'Test','[]'::jsonb,now() FROM generate_series(1,49) n`
    await expect(register([callback])).rejects.toThrow(/Too many/)
    expect(createOAuthClient).not.toHaveBeenCalled()
    expect(await stored()).toEqual([])
  },
)

grantTest(
  'registration selects public native or web clients without granting authority',
  async ({ remote, sql, stored }) => {
    for (const [type, uri] of [
      ['native', 'http://[::1]:8080/return'],
      ['web', callback],
    ]) {
      createOAuthClient.mockImplementationOnce(async () => {
        await sql`INSERT INTO public."oauthClient" (id,"clientId",name,"redirectUris","createdAt") VALUES (${type},${type},'Reader',jsonb_build_array(${uri}::text),now())`
        return { client_id: type }
      })
      const result = await remote.registerApplication(new Headers(), {
        name: ' Reader ',
        redirectUris: [uri],
      })
      expect(result).toMatchObject({ id: type, name: 'Reader', redirectUris: [uri], grants: [] })
      expect(createOAuthClient.mock.lastCall[0].body).toEqual({
        application_type: type,
        client_name: 'Reader',
        redirect_uris: [uri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      })
    }
    expect(await stored()).toEqual([])
  },
)
