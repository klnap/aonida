import { DashboardClient } from '../../src/dashboard/api/client.js'
import { expect } from 'vite-plus/test'
import { createAppHost } from '../../src/application/instance.js'
import { createAdminAPI } from '../../src/api/admin-api.js'
import { Categories } from '../../../../apps/playground/models/categories.js'
import { migrate } from '../../src/database/postgres/migrations.js'
import {
  aonidaRepositoryRoot,
  playgroundMigrations,
  withDatabase,
} from '../../../../tooling/testing/postgres/support.js'
const origin = 'http://127.0.0.1:4178'
const base = '/api/admin/management/v1/'
export async function scenario(exercise, modules = [], delivery, comments, providers) {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const host = await createAppHost(
      {
        models: [Categories],
        modules,
        ...(delivery ? { delivery } : {}),
        ...(providers ? { providers } : {}),
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: origin, secret: crypto.randomUUID() },
      },
      { root: aonidaRepositoryRoot, production: false },
    )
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
      const api = createAdminAPI(services, {
        authentication: auth,
        runRequest: host.runRequest,
        production: false,
        allowLocalMutations: true,
        comments,
      })
      async function login(address, dashboard = false) {
        const response = await authentication.handle(
          new Request(origin + '/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ email: address, password }),
          }),
          '127.0.0.1',
        )
        expect(response.status).toBe(200)
        return (dashboard ? dashboardClient : client)(
          response.headers
            .getSetCookie()
            .map((value) => value.split(';', 1)[0])
            .join('; '),
        )
      }
      function dashboardClient(cookie) {
        return new DashboardClient(origin + '/api/admin', (url, init) => {
          const headers = new Headers(init.headers)
          headers.set('cookie', cookie)
          headers.set('origin', origin)
          headers.set('host', new URL(origin).host)
          return api.request(new Request(url, { ...init, headers }))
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
          const data = await response.json()
          expect(response.status, path + ' ' + JSON.stringify(data.error ?? {})).toBe(status)
          if (status >= 400) expect(data.error.code).toBeTruthy()
          else if (!path.startsWith('/')) expect(data.contractVersion).toBe(1)
          return data
        }
      }
      await exercise({
        sql,
        request: await login(email),
        dashboard: () => login(email, true),
        anonymous: client(''),
        login,
        services,
        authentication,
        deliveries,
        owner,
        password,
      })
    } finally {
      await host.close()
    }
  })
}
