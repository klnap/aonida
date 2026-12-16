import type { Run } from '../../../modules/workflows/journal.js'
import { MikroORM } from '@mikro-orm/postgresql'
import { buildEntitySchemas } from '../../src/database/postgres/entities.js'
import { compilePostgresSchema } from '../../src/database/postgres/schema.js'
import { compileAppSchema } from '../../src/application/app-services.js'
import { expect } from 'vite-plus/test'
import type { App, Actor, Module } from '../../src/index.js'
import { createAppHost } from '../../src/application/instance.js'
import { migrate } from '../../src/database/postgres/index.js'
import { withDatabase, playgroundMigrations as migrations, type TestSQL } from '../../../../tooling/testing/postgres/support.js'

export const access = { permission: 'documents:read' } as const
const baseURL = 'http://127.0.0.1:4178'
type Host = Awaited<ReturnType<typeof createAppHost>>
export async function login(host: Host, email: string, password: string): Promise<Actor> {
  const response = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
    method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
    body: JSON.stringify({ email,password }),
  }), '127.0.0.1')
  const cookie = response.headers.getSetCookie().map(item => item.split(';',1)[0]).join('; ')
  const auth = await host.app.auth.authenticate(new Request(baseURL,{ headers: { cookie } }))
  if (auth.status !== 'ok') throw new Error('Fixture login failed')
  return auth.actor
}
export async function fixture(feature: Module, work: (context: {
  app: App; actor: Actor; sql: TestSQL; host: Host; reopen: (module: Module) => Promise<{ app: App; actor: Actor }>
}) => Promise<void>) {
  await withDatabase(async (url,sql) => {
    await migrate({ url, folder: migrations })
    if (feature.models) {
      const schema = compilePostgresSchema(compileAppSchema({ models: [],modules: [feature] }))
      const orm = await MikroORM.init({ clientUrl: url,entities: buildEntitySchemas(schema),pool: { min: 0,max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
    }
    const secret = crypto.randomUUID(), email = 'owner@example.test', password = crypto.randomUUID()
    const open = (module: Module) => createAppHost({ models: [], modules: [module], database: { url,migrations },
      delivery: { outbox: { source: 'https://example.test/', targets: [] } }, authentication: { baseURL,secret } },{ production: false })
    let host = await open(feature)
    try {
      await host.authentication.provisionSuperAdmin({ name: 'Owner', email,password })
      await work({ app: host.app, host, actor: await login(host,email,password), sql,
        async reopen(module) {
          await host.close()
          host = await open(module)
          return { app: host.app, actor: await login(host,email,password) }
        } })
    } finally { await host.close() }
  })
}
export async function persisted(sql: TestSQL, id: string) {
  const [row] = await sql.unsafe<{ body: Run; delivery: string | null }>(
    'SELECT body,delivery FROM aonida_workflows.workflow_run WHERE id=$1',[id])
  if (!row) throw Error('Expected persisted workflow')
  return row
}
export async function processReady(app: App) {
  for (let i=0; i<20; i++) {
    const batch = await app.processJobs()
    expect(batch.failed).toBe(0)
    if (!batch.claimed) return
  }
  throw Error('Run did not yield')
}
