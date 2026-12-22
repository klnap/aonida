import type { App, AppServices, TrustedActor } from 'aonida/internal'
import type { DatabaseTransaction } from 'aonida/database'
import type { JobHandlerContext } from '../jobs/jobs.js'
import { authorizeAccess } from '../auth/authorization.js'
import { actorOperationContext } from '../auth/operation-context.js'
import { OperationError } from 'aonida/errors'
import { Blocked, digest, encode, schemaIdentity, Incompatible, type Run } from './journal.js'
import type { AnyWorkflow } from './contracts.js'
import type { Catalog, Task } from './plan.js'

export type Services = Pick<AppServices,'api'|'modules'|'execution'|'accessManagement'|'permissions'> & { getApp: () => App; runOwned<T>(owner: string, work: () => T): T }
export type Transaction = DatabaseTransaction & Required<Pick<DatabaseTransaction,'workflows'|'jobs'>>
export function store(db: DatabaseTransaction): asserts db is Transaction {
  if (!db.workflows || !db.jobs?.fence)
    throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY','Workflows require transactional PostgreSQL Jobs.')
}
export class Stale extends Error { readonly stale = true }
export function transaction<T>(services: Services, work: (db: Transaction) => Promise<T>) {
  return services.api.transaction((_,db) => { store(db); return work(db) })
}
export async function locked(db: Transaction, id: string, ctx: JobHandlerContext) {
  const run = await db.workflows.read(id,true)
  if (!run || run.job !== ctx.executionId || !await db.jobs.fence!(ctx.executionId,ctx.attempt)) throw new Stale()
  return run
}
export async function queue(db: Transaction, run: Run, at = Date.now()) {
  run.job = crypto.randomUUID()
  await db.jobs.enqueue({ id: run.job, name: 'workflows.resume', input: { id: run.id },
    maxAttempts: 5, scheduledAt: new Date(at).toISOString(), actorType: 'system' })
}
export function catalog(services: Services, root: AnyWorkflow, actor: TrustedActor): Catalog {
  return {
    bind(definition, work) {
      const owner = services.modules.ordered.find(module => module.workflows?.some(item => item === definition))
      if (!owner) throw new Incompatible()
      return services.runOwned(owner.name, work)
    },
    operation(value) {
      const action = services.modules.getOperation(value)
      if (!action || action.workflow !== 'transactional' || services.modules.getOperation(action.name) !== action)
        throw new Incompatible()
      return action
    },
    child(value) {
      if (services.modules.getWorkflow(value.name) !== value) throw new Incompatible()
      if (!authorizeAccess(actor,value.access,{}).allowed) throw new Blocked()
    },
    signal(event,field) {
      if (!root.signals?.some(item => item.event === event && item.field === field)) throw new Incompatible()
    },
  }
}
export function manifest(services: Services) {
  return digest(services.modules.ordered.map(module => [
    module.name,
    (module.workflows ?? []).map(w => [w.name,w.version,w.revision ?? '',String(w.run),schemaIdentity(w.input,'input'),schemaIdentity(w.output,'output'),w.access,w.system?.access ?? null,
      (w.signals ?? []).map(s => [s.event.name,s.field,schemaIdentity(s.event.schema,'output')])]),
    (module.operations ?? []).map(a => [a.name,a.workflow ?? '',a.revision ?? '',a.access,String(a.run),schemaIdentity(a.input,'input'),schemaIdentity(a.output,'output')]),
    (module.hooks ?? []).map(hook => Object.entries(hook).map(([key,value]) => [key,String(value)])),
  ]))
}

export async function authority(services: Services, db: Transaction, run: Run, lock?: 'share') {
  const definition = services.modules.getWorkflow(run.name)
  if (!definition || run.version !== definition.version || run.manifest !== manifest(services)) throw new Incompatible()
  const grant = run.grant
  if (grant.expires <= Date.now()) throw new Blocked()
  let actor: TrustedActor
  if (grant.principal.startsWith('user:')) {
    const reader = db.accessControl
    if (!reader) throw new Blocked()
    const user = await services.accessManagement.resolveUser(grant.principal.slice(5),{
      getUserAuthorization: id => reader.getUserAuthorization(id,lock),
    })
    if (grant.expires <= Date.now() || !user || user.status !== 'active') throw new Blocked()
    actor = Object.freeze({ type: 'user', id: grant.principal, name: grant.principal, email: '', superAdmin: false,
      permissions: Object.freeze(user.permissions.filter(p => grant.permissions.includes(p))),
      roles: Object.freeze(user.roles.map(role => role.id).filter(role => grant.roles.includes(role))) })
  } else {
    if (grant.principal !== 'workflow:' + definition.name || !definition.system) throw new Blocked()
    actor = Object.freeze({ type: 'machine', id: grant.principal, name: definition.name, access: definition.system.access })
  }
  if (!authorizeAccess(actor,definition.access,{}).allowed) throw new Blocked()
  return { definition, actor }
}

// Check ownership again after the domain write. A replaced lease rolls back the entire Operation.
export async function local(services: Services, id: string, ctx: JobHandlerContext, task: Task, undo: boolean,
  settle: (db: Transaction, run: Run) => Promise<void>, plannedActor?: TrustedActor) {
  return services.api.transaction(async (transaction,db) => {
    store(db)
    const initial = await db.workflows.read(id)
    if (!initial || initial.job !== ctx.executionId || initial.cancelled && !undo) throw new Stale()
    const { actor } = await authority(services,db,initial)
    if (plannedActor && digest(plannedActor) !== digest(actor)) throw new Blocked()
    ctx.signal.throwIfAborted()
    let active = true
    try {
      const context = { ...actorOperationContext(actor,'system'), correlationId: id }
      const result = await services.execution.run({ transaction, actor, context, workflow: true, signal: ctx.signal,
        ...(db.outbox && { outbox: db.outbox }), isActive: () => active }, () =>
        services.getApp().api.execute(task.local!,task.input))
      const value = JSON.parse(encode(result))
      const release = task.undo && { name: task.undo.compensate.name,
        input: JSON.parse(encode(task.undo.prepare(result, task.input))) }
      // Validate now, but preserve the request for normal Operation parsing during compensation.
      if (release && task.undo) task.undo.compensate.input.parse(structuredClone(release.input))
      const run = await locked(db,id,ctx)
      const command = run.commands.find(c => c.key === task.command.key)
      if (!command || (undo ? !command.undo || command.undo.released : command.done || run.cancelled)) throw new Stale()
      const current = await authority(services,db,run,'share')
      if (digest(current.actor) !== digest(actor)) throw new Blocked()
      ctx.signal.throwIfAborted()
      if (undo) command.undo!.released = true
      else Object.assign(command,{ result: value, done: true, ...(release && { undo: release }) })
      await settle(db,run)
    } finally { active = false }
  })
}
