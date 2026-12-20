import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { App, TrustedActor } from 'aonida/internal'
import { OperationError } from 'aonida/errors'
import type { Logger } from 'aonida/logging'
import { defineJob } from '../jobs/jobs.js'
import { authorizeAccess } from '../auth/authorization.js'
import { committedEffect, digest, encode, type Run } from './journal.js'
import type { AnyWorkflow, Resolution, Workflows, WorkflowSnapshot, RunId } from './contracts.js'
import { authority, catalog, manifest, queue, transaction, type Services } from './execution.js'
import { bounded, resume, stop, stopInterrupted } from './runner.js'
import { plan } from './plan.js'

function deny(): never { throw new OperationError('RECORD_ACCESS_DENIED','Workflow access denied.') }
function invalid(): never { throw new OperationError('INVALID_OPERATION','Invalid workflow request or state transition.') }
// The append-only attempt position identifies one invocation, including pre-upgrade journals.
function invocation(run: Run, key: string) {
  return run.attempts.map(attempt => attempt.key).lastIndexOf(key) + 1
}
function snapshot(run: Run): WorkflowSnapshot<any> {
  const base = { id: run.id as RunId<any>, name: run.name, version: run.version,
    attempts: run.attempts.length, completed: run.commands.filter(command => command.done).length,
    committedEffects: run.commands.filter(committedEffect).length,
    compensatedEffects: run.commands.filter(command => command.undo?.released).length }
  const status = run.status
  if (status === 'failed' || status === 'compensationFailed') {
    if (!run.error || run.error.outcome === 'unknown') invalid()
    return { ...base, status, code: run.error.code, retryable: run.error.retryable, outcome: run.error.outcome }
  }
  if (status === 'reconcile') {
    const pending = run.commands.filter(c => c.entered && !c.done).map(c => c.key)
    return { ...base, status, code: 'OUTCOME_UNKNOWN', outcome: 'unknown', retryable: false,
      pending, pendingInvocations: pending.map(key => ({ key, invocation: invocation(run,key) })) }
  }
  if (status === 'succeeded') return { ...base, status, output: run.output }
  return { ...base, status }
}

type Check = (value: unknown) => Promise<TrustedActor | undefined>
type Track = <T>(work: () => Promise<T>) => Promise<T>

export function createWorkflows(services: Services, logger: Logger) {
  const definitions = services.modules.ordered.flatMap(module => module.workflows ?? [])
  const installed = definitions.length > 0
  const report = (event: string, id: string) => logger({ level: 'info',component: 'workflows',event,runId: id })
  const admission = async (definition: AnyWorkflow, value: unknown, actor: TrustedActor | undefined, key?: string) => {
    if (actor && (actor.type !== 'user' || !authorizeAccess(actor,definition.access,{}).allowed)) deny()
    if (!actor && !definition.system) deny()
    if (key !== undefined && (typeof key !== 'string' || !key || key.length > 200)) invalid()
    let input: unknown
    try { input = JSON.parse(encode(definition.input.parse(value))) } catch { invalid() }
    const principal = actor?.id ?? 'workflow:' + definition.name
    const run: Run = { id: crypto.randomUUID(), name: definition.name, version: definition.version,
      manifest: manifest(services), input, commands: [], attempts: [], job: null, status: 'queued',
      grant: { principal, expires: Date.now() + 90 * 86400000,
        permissions: actor?.type === 'user' ? actor.superAdmin ? services.permissions.all().map(p => p.id) : [...actor.permissions] : [],
        roles: actor?.type === 'user' ? [...actor.roles ?? []] : [] } }
    const id = await transaction(services,async db => {
      await authority(services,db,run)
      const existing = await db.workflows.insert(run,key ? digest(key) : null,digest([run.version,input]))
      if (!existing) invalid()
      if (existing === run.id) {
        await queue(db,run)
        await db.workflows.save(run)
      }
      return existing
    })
    report('admitted',id)
    return id as RunId<any>
  }

  function api(check: Check, track: Track): Workflows {
    const caller = async (raw: unknown) => {
      const current = services.execution.current()
      if (current?.transaction || current && current.actor !== raw) deny()
      const actor = await check(raw)
      if (!actor || actor.type !== 'user') deny()
      return actor
    }
    const inspect = async (id: string, raw: unknown, action: 'get'|'retry'|'cancel'|'reconcile', resolution?: Resolution) => {
      const actor = await caller(raw)
      if (!z.uuid().safeParse(id).success) invalid()
      let resolved: { result: unknown } | undefined
      let request: string | undefined
      if (action === 'reconcile') {
        if (!actor.superAdmin || !resolution || typeof resolution.key !== 'string' ||
          !Number.isSafeInteger(resolution.invocation) || resolution.invocation < 1 ||
          typeof resolution.evidence !== 'string' || !resolution.evidence.trim() || resolution.evidence.length > 256 ||
          !['committed','noEffect'].includes(resolution.outcome)) deny()
        request = digest([actor.id,resolution.outcome,resolution.evidence,
          resolution.outcome === 'committed' ? resolution.output : null])
        if (resolution.outcome === 'committed') {
          const decision = resolution
          const initial = await transaction(services,async db => {
            const run = await db.workflows.read(id)
            if (!run || invocation(run,decision.key) !== decision.invocation) invalid()
            if (run.resolutions?.some(r => r.invocation === decision.invocation)) return
            if (run.status !== 'reconcile') invalid()
            return { run, ...await authority(services,db,run) }
          })
          if (initial) {
            const signal = AbortSignal.timeout(5000)
            const { tasks } = await bounded(signal,() => plan(initial.run,initial.definition,
              catalog(services,initial.definition,initial.actor),signal))
            const remote = tasks.find(t => t.command.key === decision.key)?.remote
            if (!remote) invalid()
            resolved = { result: JSON.parse(encode(remote.output.parse(decision.output))) }
          }
        }
        if (!(await caller(raw)).superAdmin) deny()
      }
      return transaction(services,async db => {
        const run = await db.workflows.read(id,action !== 'get')
        const definition = run && services.modules.getWorkflow(run.name)
        if (!run || !definition || !(actor.superAdmin || actor.id === run.grant.principal &&
          authorizeAccess(actor,definition.access,{}).allowed)) {
          if (action === 'get') return null
          deny()
        }
        if (action === 'get') return snapshot(run)
        if (action === 'cancel') {
          if (run.cancelled || ['succeeded','cancelled','compensated','compensating','compensationFailed'].includes(run.status))
            return snapshot(run)
          run.cancelled = true
          if (run.job) await db.jobs.requestCancel(run.job)
          await stop(db,run,'CANCELLED')
        } else {
          await authority(services,db,run)
          if (action === 'retry') {
            if (!['failed','compensationFailed'].includes(run.status) || !run.error?.retryable) invalid()
            run.status = run.status === 'compensationFailed' ? 'compensating' : 'queued'
          } else {
            if (!resolution || !request || invocation(run,resolution.key) !== resolution.invocation) invalid()
            const prior = run.resolutions?.find(r => r.invocation === resolution.invocation)
            if (prior) {
              if (prior.request !== request || prior.key !== resolution.key) invalid()
              return snapshot(run)
            }
            if (run.status !== 'reconcile') invalid()
            const command = run.commands.find(c => c.key === resolution.key && c.entered && !c.done)
            if (!command) invalid()
            if (resolution.outcome === 'committed') {
              if (!resolved) invalid()
              command.result = resolved.result
              command.done = true
            }
            command.entered = false
            ;(run.resolutions ??= []).push({ key: command.key, invocation: resolution.invocation, request, by: actor.id, at: Date.now(), evidence: resolution.evidence, outcome: resolution.outcome })
            if (run.commands.some(c => c.entered && !c.done) || run.cancelled) {
              await stop(db,run,'CANCELLED')
              return snapshot(run)
            }
            if (run.error?.outcome === 'rolledBack' && run.error.code !== 'RETRY') {
              await stop(db,run,run.error.code)
              return snapshot(run)
            }
            run.status = 'queued'
          }
          delete run.error
          await queue(db,run)
          await db.workflows.save(run)
        }
        return snapshot(run)
      })
    }
    const api: Workflows = {
      start(request: string | AnyWorkflow, value: unknown, options: { actor: TrustedActor; idempotencyKey?: string }) {
        return track(async () => {
          const definition = services.modules.getWorkflow(typeof request === 'string' ? request : request.name)
          if (!definition || typeof request !== 'string' && definition !== request) invalid()
          return admission(definition,value,await caller(options.actor),options.idempotencyKey)
        })
      },
      get: (id,options) => track(() => inspect(id,options.actor,'get')),
      cancel: (id,options) => track(async () => (await inspect(id,options.actor,'cancel'))!),
      retry: (id,options) => track(async () => (await inspect(id,options.actor,'retry'))!),
      reconcile: (id,{ actor,...decision }) => track(async () => (await inspect(id,actor,'reconcile',structuredClone(decision)))!),
      wait: (id,{ actor,signal,timeoutMs }) => track(async () => {
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30000) invalid()
        const end = Date.now() + timeoutMs
        for (;;) {
          signal?.throwIfAborted()
          const state = await inspect(id,actor,'get')
          if (!state) deny()
          if (Date.now() >= end || !['queued','waiting','running','compensating'].includes(state.status)) return state
          await delay(Math.min(250,end-Date.now()),undefined,{ signal })
        }
      }),
    }
    return Object.freeze(api)
  }

  const jobs = installed ? [defineJob({
    name: 'workflows.resume', input: z.object({ id: z.uuid() }), maxAttempts: 5, timeoutMs: 120000, manualRetry: false,
    async run({ input,ctx }) {
      await resume(services,input.id,ctx)
      report('turn',input.id)
    },
  }), ...definitions.filter(w => w.system?.scheduleInput !== undefined).map(w => defineJob({
    name: 'workflows.start.' + w.name, input: z.strictObject({}),
    async run({ ctx }) { return admission(w,w.system!.scheduleInput,undefined,'schedule:' + ctx.executionId) },
  }))] : []

  function subscribe(app: App) {
    const fields = new Map<string,Set<string>>()
    for (const w of definitions) {
      for (const { event,field } of w.signals ?? []) {
        const names = fields.get(event.name) ?? new Set<string>()
        fields.set(event.name,names.add(field))
      }
      const event = w.system?.event
      if (event) app.events.on(event,async ({ eventId,payload }) => {
        if (!eventId) invalid()
        await admission(w,payload,undefined,'event:' + eventId)
      },{ id: 'workflow.start.' + digest(w.name) })
    }
    for (const event of services.modules.ordered.flatMap(m => m.events ?? [])) {
      const matches = fields.get(event.name)
      if (!matches) continue
      app.events.on(event,async ({ eventId,payload }) => {
        if (!eventId) invalid()
        for (const field of [...matches].sort()) {
          const value = (payload as Record<string,unknown> | null)?.[field]
          if (!['string','number','boolean'].includes(typeof value)) continue
          await transaction(services,async db => {
            const id = await db.workflows.deliver(digest([event.name,field,value]),eventId,payload)
            if (!id) return
            const run = await db.workflows.read(id,true)
            if (run?.status !== 'waiting') return
            if (run.job) await db.jobs.requestCancel(run.job)
            run.status = 'queued'
            await queue(db,run)
            await db.workflows.save(run)
          })
        }
      },{ id: 'workflow.wait.' + digest(event.name) })
    }
  }
  async function maintain() {
    if (!installed) return
    await transaction(services,async db => {
      await db.workflows.prune()
      for (const run of await db.workflows.stranded()) {
        if (await stopInterrupted(db,run)) continue
        if (run.commands.some(c => c.entered && !c.done)) await stop(db,run,'UNKNOWN')
        else if (run.error && run.error.code !== 'RETRY') await stop(db,run,run.error.code,run.status === 'compensating')
        else {
          // Outstanding provider calls were handled above. A fenced local writer cannot commit.
          const interrupted = run.attempts.filter(a => a.outcome === 'entered')
          for (const attempt of interrupted) attempt.outcome = 'interrupted'
          run.error = { code: 'DELIVERY_EXHAUSTED', outcome: interrupted.length ? 'rolledBack' : 'notStarted', retryable: true }
          run.status = run.status === 'compensating' ? 'compensationFailed' : 'failed'
          run.job = null
          await db.workflows.save(run)
        }
      }
    })
  }
  // All workflow definitions share one resume job. A partially upgraded worker
  // cannot safely claim that job when another definition is still in use.
  async function checkActivation() {
    if (!installed) return
    const missing = await transaction(services, db =>
      db.workflows.unavailablePendingDefinition(definitions.map(definition => definition.name)))
    if (missing) throw new OperationError('INVALID_CONFIG',
      `Pending workflow "${missing}" is unavailable. Restore its module and reconcile outstanding runs before deactivation.`)
  }
  return { jobs, api, subscribe, maintain, checkActivation }
}
