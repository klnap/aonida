import { compileAppSchema } from '../../src/application/app-services.js'
import { diffSchema } from '../../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../../src/database/postgres/schema.js'
import { DashboardClient } from '../../src/dashboard/api/client.js'
import { expect } from 'vite-plus/test'
import { createAppHost } from '../../src/application/instance.js'
import { atApiPath } from '../../src/api/route-prefix.js'
import { createAdminAPI } from '../../src/api/admin-api.js'
import Categories from '../../../../apps/playground/models/categories.js'
import { migrate } from '../../src/database/postgres/migrations.js'
import {
  aonidaRepositoryRoot,
  playgroundMigrations,
  withDatabase,
} from '../../../../tooling/testing/postgres/support.js'
const origin = 'http://127.0.0.1:4178'
export async function indexSearch({ sql, url }, models = [Categories]) {
  const { preparePostgresSearch, backfillPostgresSearch } =
    await import('../../src/database/postgres/index.js')
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
  await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
  const schema = compileAppSchema({ models })
  await preparePostgresSearch({ url, schema })
  for (let batch = 0; batch < 10; batch++) {
    if ((await backfillPostgresSearch({ url, schema }, 100)).ready) return
  }
  throw new Error('Search fixture did not finish indexing.')
}

export async function scenario(
  exercise,
  modules = [],
  delivery,
  comments,
  providers,
  {
    models = [Categories],
    encryption,
    translationDrift,
    queryPlayground = false,
    discovery = false,
    productionAPI = false,
    apiPath = '/api',
    contentAPI,
    accessManagement,
    receiptScope,
  } = {},
) {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const additions = models.filter((model) => model !== Categories)
    if (additions.length) {
      const schema = compilePostgresSchema(compileAppSchema({ models: additions, encryption, modules }))
      const plan = await diffSchema({ url, schema })
      await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    }
    const secret = crypto.randomUUID()
    const openHost = () => createAppHost(
      {
        models, encryption,
        ...(contentAPI ? { contentAPI } : {}),
        ...(accessManagement ? { accessManagement } : {}),
        modules,
        ...(translationDrift ? { translationDrift } : {}),
        ...(delivery ? { delivery } : {}),
        ...(providers ? { providers } : {}),
        database: { url, migrations: playgroundMigrations, ...(receiptScope ? { receiptScope } : {}) },
        authentication: { baseURL: origin, secret },
      },
      { root: aonidaRepositoryRoot, production: false },
    )
    const host = await openHost()
    const replicas = []
    try {
      const { authentication, services } = host
      const password = crypto.randomUUID() + 'A9!'
      const email = 'owner@example.test'
      await authentication.provisionSuperAdmin({ name: 'Owner', email, password })
      const [owner] = await services.accessManagement.lookupActiveUsers({ query: email, limit: 1 })
      const deliveries = []
      const auth = Object.create(authentication, {
        emailDeliveryAvailable: { value: true },
        sendInvitationEmail: {
          value: async (mail) => {
            deliveries.push(mail)
            if (mail.to === 'failure@example.test') throw new Error('private mail provider failure')
          },
        },
      })
      const base = apiPath + '/admin/management/v1/'
      const adminAPI = (instance, identity) => atApiPath(createAdminAPI(instance.services, {
        apiPath,
        authentication: identity,
        runRequest: instance.runRequest,
        execute: instance.app.api.execute,
        production: productionAPI,
        ...(productionAPI ? { origin } : {}),
        allowLocalMutations: true,
        allowQueryPlayground: queryPlayground,
        allowLocalSearch: discovery,
        allowLocalEditorialFeed: discovery,
        comments,
      }), apiPath)
      const api = adminAPI(host, auth)
      async function login(address, dashboard = false, instance = host) {
        const response = await authentication.handle(
          new Request(origin + '/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ email: address, password }),
          }),
          '127.0.0.1',
        )
        expect(response.status).toBe(200)
        return (dashboard ? cookie => dashboardClient(cookie, instance) : client)(
          response.headers
            .getSetCookie()
            .map((value) => value.split(';', 1)[0])
            .join('; '),
        )
      }
      function dashboardClient(cookie, instance) {
        const target = instance === host ? api : adminAPI(instance, instance.authentication)
        return new DashboardClient(origin + apiPath + '/admin', (url, init) => {
          const headers = new Headers(init.headers)
          headers.set('cookie', cookie)
          headers.set('origin', origin)
          headers.set('host', new URL(origin).host)
          const request = new Request(url, { ...init, headers })
          return new URL(url).pathname.startsWith('/api/auth/')
            ? instance.authentication.handle(request, '127.0.0.1')
            : target.request(request)
        })
      }
      function client(cookie) {
        return async (path, method = 'GET', body, status = 200, headers = {}) => {
          const response = await api.request(
            new Request(origin + (path.startsWith('/') ? path : base + path), {
              method,
              headers: {
                cookie,
                host: new URL(origin).host,
                origin,
                ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
                ...headers,
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          )
          if (status === 'raw') return response
          const data = await response.json()
          expect(response.status, path + ' ' + JSON.stringify(data.error ?? {})).toBe(status)
          if (status >= 400) expect(data.error.code).toBeTruthy()
          else if (!path.startsWith('/')) expect(data.contractVersion).toBe(1)
          return data
        }
      }
      await exercise({
        url,
        sql,
        dashboardFetch: request => api.fetch(request),
        request: await login(email),
        dashboard: () => login(email, true),
        async replicaDashboard() {
          const replica = await openHost()
          replicas.push(replica)
          return login(email, true, replica)
        },
        anonymous: client(''),
        login,
        services,
        authentication,
        deliveries,
        owner,
        password,
      })
    } finally {
      await Promise.all([host, ...replicas].map(instance => instance.close()))
    }
  })
}

export function customScenario(models, exercise, modules = [], translationDrift) {
  return scenario(exercise, modules, undefined, undefined, undefined, { models, translationDrift })
}
