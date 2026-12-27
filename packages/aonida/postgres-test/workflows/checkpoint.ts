import { catalog, actions } from './catalog.ts'
// Test-only adapter over the built host. No changes to the production transaction surface.
import { randomUUID } from 'node:crypto'
import { Job, Model, Operation, type Actor, type Module } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'
import { createAppHost } from '../../dist/packages/aonida/src/application/instance.js'

export const models = [...catalog, Model({
  name: 'reservation', localization: 'none', lifecycle: { drafts: true, revisions: true }, schema: { title: text({ required: false }) },
})]
const access = { permission: 'documents:read' } as const
const receipt = z.object({ id: z.string(), version: z.number() })
const input = z.object({ title: z.string() })
const insert = Operation.mutation({
  name: 'stock.insert', input, access, output: receipt,
  async run({ input, ctx }) {
    const row = await ctx.documents.create({ model: 'reservation', data: input })
    return { id: row.id, version: row.version! }
  },
})
export const reserve = Operation.mutation({
  name: 'stock.reserve', input, access, output: receipt,
  async run({ app, input }) {
    const saved = await app.api.execute(insert, input)
    return input.title === 'invalid' ? { ...saved, version: NaN } : saved
  },
})
export const release = Operation.mutation({
  name: 'stock.release', input: receipt, access, output: receipt,
  async run({ ctx, input }) {
    const row = await ctx.documents.update({ model: 'reservation', id: input.id,
      data: { title: 'released' }, expectedVersion: input.version })
    return { id: row.id, version: row.version! }
  },
})
const wake = Job({ name: 'probe.resume', input: z.object({ key: z.string() }), async run() {} })
const baseURL = 'http://127.0.0.1:4178'
export type Config = { url: string; migrations: string; secret: string }
export function open(config: Config, extra: Module[] = []): ReturnType<typeof createAppHost> {
  return createAppHost({
    models, modules: [{ name: 'stock', operations: [insert, reserve, release, ...actions], jobs: [wake] }, ...extra],
    database: { url: config.url, migrations: config.migrations },
    authentication: { baseURL, secret: config.secret },
  }, { production: false })
}
export type Host = Awaited<ReturnType<typeof open>>
export async function login(host: Host, email: string, password: string): Promise<Actor> {
  const response = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
    method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  }), '127.0.0.1')
  const cookie = response.headers.getSetCookie().map(item => item.split(';', 1)[0]).join('; ')
  const auth = await host.app.auth.authenticate(new Request(baseURL, { headers: { cookie } }))
  if (auth.status !== 'ok') throw new Error('Fixture login failed')
  return auth.actor
}

export type Fence = { job: string; owner: string; attempt: number }
export async function checkpoint<I, O>(host: Host, actor: Actor, key: string, action: Operation<I, O>, input: I,
  options: { fence?: Fence; beforeCommit?: () => Promise<void>; prepare?: (output: O) => unknown } = {}) {
  const { services, app } = host
  return host.runRequest(actor, 'local-api', async () => {
    const scope = services.execution.current()!
    return services.api.transaction(async (transaction, database) => {
      let active = true
      try {
        return await services.execution.run({ ...scope, transaction, isActive: () => active,
          ...(database.outbox && { outbox: database.outbox }) }, async () => {
          const output = await app.api.execute(action, input)
          // A disposable BEFORE INSERT trigger projects the receipt and strips it from the wakeup.
          await database.jobs!.enqueue({ id: randomUUID(), name: wake.name, maxAttempts: 3,
            scheduledAt: new Date().toISOString(), input: JSON.parse(JSON.stringify({
              key, output, compensation: options.prepare?.(output), fence: options.fence,
            })) })
          await options.beforeCommit?.()
          return output
        })
      } finally { active = false }
    })
  })
}
