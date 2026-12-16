import { expect, test, vi } from 'vite-plus/test'
import { z } from 'zod'
import { authority, manifest, type Services, type Transaction } from './execution.js'
import { Blocked, Incompatible, type Run } from './journal.js'
import { defineWorkflow } from './contracts.js'

const permission = 'documents:read'
const flow = defineWorkflow({ name: 'probe.read',version: 1,access: { permission },input: z.string(),
  async run({ input }) { return input } })

test('deferred authority intersects roles and permissions and checks expiration on both sides of IAM',async () => {
  const grant = { principal: 'user:reader',permissions: [permission,'old'],roles: ['role','removed'],expires: 200 }
  const user = { status: 'active',superAdmin: true,permissions: [permission,'new'],roles: [{ id: 'role' },{ id: 'added' }] }
  let current: typeof user | undefined = user
  const getUserAuthorization = vi.fn(async () => current)
  const db = { accessControl: { getUserAuthorization } } as unknown as Transaction
  const services = { modules: { ordered: [],getWorkflow: (name: string) => name===flow.name ? flow : undefined },
    accessManagement: { resolveUser: (id: string,reader: { getUserAuthorization(id: string): unknown }) => reader.getUserAuthorization(id) },
  } as unknown as Services
  const run = { name: flow.name,version: 1,manifest: manifest(services),grant } as Run
  const check = () => authority(services,db,run,'share')
  const clock = vi.spyOn(Date,'now').mockReturnValue(200)
  try {
    await expect(check()).rejects.toThrow(Blocked)
    expect(getUserAuthorization).not.toHaveBeenCalled()
    clock.mockReturnValueOnce(199)
    await expect(check()).rejects.toThrow(Blocked)
    clock.mockReturnValue(199)
    const result = await check()
    expect(getUserAuthorization).toHaveBeenLastCalledWith('reader','share')
    expect(result.definition).toBe(flow)
    expect(result.actor).toEqual({ type: 'user',id: grant.principal,name: grant.principal,email: '',superAdmin: false,
      permissions: [permission],roles: ['role'] })
    expect(Object.isFrozen(result.actor)).toBe(true)
    if (result.actor.type !== 'user') throw Error('Expected user')
    expect(Object.isFrozen(result.actor.permissions)).toBe(true)
    expect(Object.isFrozen(result.actor.roles)).toBe(true)
    await expect(authority(services,{} as Transaction,run)).rejects.toThrow(Blocked)
    for (current of [undefined,{ ...user,status: 'inactive' },{ ...user,permissions: [] }])
      await expect(check()).rejects.toThrow(Blocked)
    for (const patch of [{ name: 'missing' },{ manifest: 'old' },{ version: 2 }])
      await expect(authority(services,db,{ ...run,...patch })).rejects.toThrow(Incompatible)
    grant.principal = 'workflow:' + flow.name
    await expect(check()).rejects.toThrow(Blocked)
  } finally { clock.mockRestore() }
})

test('machine profiles require an exact workflow principal and current permission',async () => {
  const access = { permissions: [permission],models: [],locales: [] }
  const definition = defineWorkflow({ ...flow,system: { access,scheduleInput: 'value' } })
  const services = { modules: { ordered: [],getWorkflow: () => definition } } as unknown as Services
  const grant: Run['grant'] = { expires: Date.now()+60000,principal: 'workflow:other',roles: [],permissions: [] }
  const run = { name: flow.name,version: 1,manifest: manifest(services),grant } as Run
  const check = () => authority(services,{} as Transaction,run)
  await expect(check()).rejects.toThrow(Blocked)
  grant.principal = 'workflow:' + flow.name
  const { actor } = await check()
  expect(actor).toEqual({ type: 'machine',id: grant.principal,name: flow.name,access })
  expect(Object.isFrozen(actor)).toBe(true)
  const denied = defineWorkflow({ ...definition,access: { permission: 'documents:write' } })
  await expect(authority({ modules: { ordered: [],getWorkflow: () => denied } } as unknown as Services,
    {} as Transaction,run)).rejects.toThrow(Blocked)
})
