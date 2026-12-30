import { api as local, cache, modules, jobs, events } from '../src/application/facades.js'
import { expect, test } from 'vite-plus/test'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'
import { compileAppSchema } from '../src/application/app-services.js'
import { createAppHost, Operation, Event } from '../src/application/instance.js'
import { Model, text } from '../src/models/declarations.js'
import { login } from './testing/workflows.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { diffSchema } from '../src/database/postgres/migrations.js'
import {
  aonidaRepositoryRoot,
  playgroundMigrations,
  withDatabase,
} from '../../../tooling/testing/postgres/support.js'
import { Module } from '../src/models/types.js'

test('scoped APIs retain authority and transaction, dormant durable subscriptions resume exactly once', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const model = 'reservation'
    const models = [
      Model({
        name: model,
        localization: 'field',
        schema: { title: text({ required: false, localized: true }) },
      }),
    ]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const delivered: string[] = []
    const event = Event({ name: 'inventory.reserved', durable: true, schema: z.string() })
    const access = { permission: 'documents:read' } as const
    const job = Job({ name: 'inventory.process', input: z.string(), async run() {} })
    const pending = () => sql`select id from public.cms_job_execution where job_name='inventory.process'`
    const reserve = Operation.mutation({
      name: 'inventory.reserve',
      access,
      input: z.string(),
      async run({ app, ctx, input }) {
        expect(ctx.locale).toBe('en')
        expect(() => modules.has('inventory')).toThrow(/must declare/)
        expect(() => app.modules.has('loans')).toThrow(/must declare/)
        expect(() => modules.has('loans')).toThrow(/must declare/)
        await expect(local.execute('loans.issue', true)).rejects.toMatchObject({ code: 'MODULE_DEPENDENCY_NOT_DECLARED' })
        expect(await cache.set('transaction', input)).toBe(false)
        const doc = await local.create({ model, data: { title: input } })
        await events.emit(event, doc.id)
        await jobs.enqueue(job.name, doc.id)
        expect(await pending()).toHaveLength(0)
        return doc.id
      },
    })
    const inventory = Module({
      name: 'inventory',
      events: [event],
      api: { reserve }, jobs: [job],
    })
    const issue = Operation.mutation({
      name: 'loans.issue',
      access,
      input: z.boolean(),
      async run({ app, ctx, input }) {
        expect(ctx.app).toBe(app)
        expect(() => ctx.app.modules.has('notifications')).toThrow(/must declare/)
        const api = modules.get('inventory') as { reserve(title: string): Promise<string> }
        const id = await api.reserve('Book')
        expect(modules.has('inventory')).toBe(true)
        expect(modules.optional('absent')).toBeUndefined()
        expect((await app.api.find({ pagination: { total: true }, model })).results.map((doc) => doc.id)).toEqual([id])
        if (!input) throw Error('rollback probe')
        return id
      },
    })
    const reviewed = new Set<string>()
    const loans = Module({
      name: 'loans',
      modules: { required: ['inventory'], optional: ['absent'] },
      operations: [issue],
      qualityRules: [{
        id: 'availability',
        evaluate({ documentId }) {
          expect(modules.has('inventory')).toBe(true)
          expect(() => modules.has('notifications')).toThrow(/must declare/)
          reviewed.add(documentId)
          return []
        },
      }],
    })
    const grant = 'notifications:send'
    const send = Operation.mutation({
      name: 'notices.send',
      access: { permission: grant },
      input: z.string(),
      run: () => true,
    })
    const notifications = Module({
      name: 'notifications',
      operations: [send],
      permissions: { 'send': 'Send' },
      subscriptions: [
        (app) =>
          app.events.on(
            event,
            ({ payload, app }) => {
              expect(() => app.modules.has('inventory')).toThrow(/must declare/)
              expect(() => modules.has('inventory')).toThrow(/must declare/)
              delivered.push(payload)
            },
            { id: 'notifications.reserved' },
          ),
      ],
    })
    const authentication = { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() }
    const open = (enabled: boolean) =>
      createAppHost(
        {
          models,
          modules: [loans, inventory, notifications({ enabled })],
          database: { url, migrations: playgroundMigrations },
          authentication,
          delivery: {
            outbox: {
              source: 'https://example.test/',
              targets: ['website'],
              dispatcher: {
                async dispatch() {
                  return {
                    status: 'accepted',
                    results: [{ target: 'website', status: 'accepted' }],
                  }
                },
              },
            },
          },
        },
        { root: aonidaRepositoryRoot, production: false },
      )
    let host = await open(true)
    try {
      const credentials = {
        name: 'Owner',
        email: 'owner@example.test',
        password: 'a-secure-owner-password-2026',
      }
      await host.authentication.provisionSuperAdmin(credentials)
      const [owner] = await host.services.accessManagement.lookupActiveUsers({
        query: credentials.email,
        limit: 1,
      })
      const actorId = owner!.id
      const role = await host.services.accessManagement.createRole({
        name: 'Sender',
        actorId,
        permissions: [grant],
      })
      const actor = await login(host, credentials.email, credentials.password)
      const api = host.app.modules.get('inventory') as { reserve(title: string): Promise<string> }
      await expect(api.reserve('Book')).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(
        host.app.api.execute(issue, false, { actor, locale: 'en' }),
      ).rejects.toMatchObject({ cause: expect.objectContaining({ message: 'rollback probe' }) })
      expect(await host.app.api.find({ pagination: { total: true }, model, locale: 'en' }, { actor }))
        .toMatchObject({ pagination: { total: { items: 0 } } })
      expect(await pending()).toHaveLength(0)
      const id = await host.app.api.execute(issue, true, { actor, locale: 'en' })
      await host.runRequest(actor, 'studio', async () => {
        await host.services.api.inspectQuality({ model, id, locale: 'en', stage: 'draft' })
        expect(modules.has('notifications')).toBe(true)
      })
      expect([...reviewed]).toEqual([id])
      expect(await pending()).toHaveLength(1)
      await host.app.close()
      host = await open(false)
      expect(host.app.modules.has('notifications')).toBe(false)
      const disabledActor = await login(host, credentials.email, credentials.password)
      await expect(
        host.app.api.execute(send, 'hello', { actor: disabledActor }),
      ).rejects.toMatchObject({ code: 'OPERATION_NOT_FOUND' })
      expect(await host.services.accessManagement.canUser(actorId, grant)).toBe(false)
      expect(
        (await host.services.accessManagement.listRoles()).find((r) => r.id === role.id)
          ?.permissions,
      ).toEqual([])
      await expect(
        host.services.accessManagement.updateRole({
          id: role.id,
          name: 'Modified',
          actorId,
          expectedVersion: role.version,
          permissions: ['documents:read'],
        }),
      ).rejects.toThrow(/unavailable role permissions/)
      expect(await host.app.processOutbox()).toMatchObject({ retrying: 0, accepted: 0 })
      expect(delivered).toEqual([])
      await host.app.close()
      host = await open(true)
      expect(
        (await host.services.accessManagement.listRoles()).find((r) => r.id === role.id)
          ?.permissions,
      ).toEqual([grant])
      expect(await host.app.processOutbox()).toMatchObject({ accepted: 1 })
      expect(await host.app.processOutbox()).toMatchObject({ accepted: 0 })
      expect(delivered).toEqual([id])
    } finally {
      await host.app.close()
    }
  })
}, 30000)
