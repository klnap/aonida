import { normalizePagination } from 'aonida/internal'
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { authorizeAccess, Job, Module, Operation, type Actor } from 'aonida'
import { z } from 'zod'
import { actorOperationContext } from '../../dist/packages/modules/auth/operation-context.js'
import { login } from './checkpoint.js'
import { fixture } from './fixture.js'

test('admission, inspection and deferred Operations require distinct current authority', async () => {
  const calls: string[] = []
  const read = Operation.mutation({
    name: 'team.read', input: z.string(), access: { permission: 'teams:read' },
    run({ input, ctx }) { calls.push(input); return ctx.actor.type },
  })
  const extra = Operation.mutation({
    name: 'team.extra', input: z.string(), access: { permission: 'documents:read' },
    run() { throw new Error('must never enter') },
  })
  const nested = Operation.mutation({
    name: 'team.nested', input: z.string(), access: read.access,
    run: ({ app, input }) => app.api.execute(extra, input),
  })
  let resume!: (intent: string) => Promise<string>
  const delivery = Job({
    name: 'team.resume', input: z.object({ intent: z.string() }),
    async run({ input, app }) {
      // The delivery runs as system. No authenticated Operation actor is inherited.
      await expect(app.api.execute(read, input.intent)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      return resume(input.intent)
    },
  })
  const team = Module({ name: 'team', modules: { required: ['stock'] }, operations: [read, extra, nested], jobs: [delivery] })
  await fixture(async ({ host, sql, actor: owner }) => {
    const { accessManagement: iam, api, execution } = host.services
    const ownerId = owner.id.replace(/^user:/, '')
    const role = await iam.createRole({ name: 'Reader', actorId: ownerId, permissions: ['teams:read'] })
    const broader = await iam.createRole({ name: 'Both', actorId: ownerId, permissions: ['teams:read', 'documents:read'] })
    const email = 'reader@example.test', password = randomUUID()
    const invitation = await iam.createInvitation({ email, actorId: ownerId, roleIds: [role.id], expiresInDays: 1 })
    const person = { firstName: 'Read', lastName: 'Only' }
    const userId = await host.authentication.establishInvitedAccount({ ...person, email, password })
    await iam.acceptInvitation({ ...person, token: invitation.token, userId })
    const reader = await login(host, email, password)
    await sql.unsafe('CREATE TABLE probe_grant (run text PRIMARY KEY, initiator text, ceiling text[], cancelled boolean DEFAULT false)')
    await host.runRequest(reader, 'local-api', async current => {
      if (current?.type !== 'user' || !authorizeAccess(current, read.access, {}).allowed) throw new Error('start denied')
      await sql`INSERT INTO probe_grant(run,initiator,ceiling) VALUES ('one',${current.id},${current.permissions})`
    })
    const inspect = (actor: Actor) => host.runRequest(actor, 'local-api', async current => {
      if (!current || !authorizeAccess(current, read.access, {}).allowed) throw new Error('inspection denied')
      return sql`SELECT run FROM probe_grant WHERE initiator=${current.id}`
    })
    expect(await inspect(reader)).toEqual([{ run: 'one' }])
    expect(await inspect(owner)).toEqual([])
    await expect(inspect({ ...reader })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    // Only the private fixture can establish a non-session scope. Exercise the
    // restricted branch of existing IAM, without minting a credential or actual OAuth grant.
    resume = async intent => {
      const [grant] = await sql`SELECT * FROM probe_grant WHERE run='one' AND NOT cancelled`
      if (!grant) throw new Error('cancelled')
      const id = String(grant.initiator).replace(/^user:/, '')
      const current = await iam.resolveUser(id)
      if (current?.status !== 'active') throw new Error('inactive or missing')
      const permissions = current.permissions.filter(permission => (grant.ceiling as string[]).includes(permission))
      const actor: Actor = {
        type: 'delegated', id: 'grant:probe:' + id, grantedBy: id, clientId: 'probe', name: 'Probe',
        access: { permissions, models: [], locales: [], fields: [] },
      }
      if (!authorizeAccess(actor, read.access, {}).allowed) throw new Error('resume denied')
      return api.transaction(transaction => execution.run({
        actor, transaction, context: actorOperationContext(actor, 'system', permissions),
      }, () => host.app.api.execute(intent === 'nested' ? nested : read, intent)))
    }
    await iam.assignRoles({ actorId: ownerId, userId, roleIds: [broader.id] })
    await expect(resume('nested')).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await host.authentication.revokeUserSessions(userId)
    await expect(inspect(reader)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    const queued = await host.app.jobs.enqueue(delivery.name, { intent: 'resume' })
    expect(await host.app.processJobs()).toMatchObject({ completed: 1 })
    expect(await host.app.jobs.get(queued.id)).toMatchObject({ result: 'delegated' })
    await iam.assignRoles({ actorId: ownerId, userId, roleIds: [] })
    for (const action of ['retry', 'compensate', 'event']) await expect(resume(action)).rejects.toThrow('resume denied')
    const [user] = (await iam.listUsers({ query: email, window: { plan: normalizePagination({ limit: 1, total: true }), binding: {}, secret: undefined } })).results
    await iam.setUserStatus({ actorId: ownerId, userId, status: 'inactive', expectedVersion: user!.version })
    await expect(resume('retry')).rejects.toThrow('inactive or missing')
    await sql`UPDATE probe_grant SET initiator=${'user:' + randomUUID()}`
    await expect(resume('event')).rejects.toThrow('inactive or missing')
    await sql`UPDATE probe_grant SET cancelled=true`
    await expect(resume('retry')).rejects.toThrow('cancelled')
    expect(calls).toEqual(['resume'])
  }, [team])
}, 30000)
