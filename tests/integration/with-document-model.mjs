import { expect } from 'vite-plus/test'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { compilePostgresSchema, diffSchema, migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

export function withModel(definition, run) {
  return withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const config = { models: [definition] }
    const plan = await diffSchema({ url, schema: compilePostgresSchema(compileAppSchema(config)) })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const host = await createAppHost({ ...config, database: { url, migrations: playgroundMigrations } }, { production: false })
    try {
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const origin = 'http://127.0.0.1:4178'
      const response = await host.authentication.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(credentials),
      }), '127.0.0.1')
      expect(response.status).toBe(200)
      const cookie = response.headers.getSetCookie().map(item => item.split(';', 1)[0]).join('; ')
      const auth = await host.app.auth.authenticate(new Request(origin, { headers: { cookie } }))
      expect(auth.status).toBe('ok')
      await run(host.app.api, auth.actor)
    } finally { await host.close() }
  })
}
