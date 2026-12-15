import type { JobHandlerContext } from '../jobs/jobs.js'
import { JobError } from '../jobs/jobs.js'
import { isOperationError } from 'aonida/errors'
import { WorkflowRetry } from './contracts.js'
import { Blocked, committedEffect, digest, encode, exhaustedInterruptions, Incompatible, mayRetry, pendingUndo, type Run } from './journal.js'
import { authority, catalog, local, locked, queue, Stale, transaction, type Services, type Transaction } from './execution.js'
import { plan, type Task } from './plan.js'

function transient(error: unknown): boolean {
  for (let depth = 0; depth < 5 && error instanceof Error; depth++, error = error.cause)
    if (error instanceof WorkflowRetry) return true
  return false
}
function failed(run: Run, code: string, retryable: boolean, undo: boolean) {
  // Settlement already classified the failed occurrence. Earlier receipts are independent.
  const outcome = code === 'IRREVERSIBLE' ? 'committed'
    : run.error?.code === code && run.error.outcome === 'rolledBack' ? 'rolledBack' : 'notStarted'
  run.error = { code, retryable, outcome }
  run.status = undo ? 'compensationFailed' : 'failed'
  run.job = null
}
export async function stop(db: Transaction, run: Run, code: string, undo = false) {
  run.job = null
  for (const attempt of run.attempts) {
    if (attempt.outcome !== 'entered') continue
    const command = run.commands.find(c => c.key === attempt.key)
    attempt.outcome = command?.entered && !command.done ? 'unknown' : 'interrupted'
  }
  if (run.commands.some(c => c.entered && !c.done)) {
    run.status = 'reconcile'
  } else if (undo || ['ACCESS_DENIED','INCOMPATIBLE','LIMIT'].includes(code)) {
    failed(run,code,code !== 'LIMIT' && run.attempts.length < 1024,undo)
  } else if (pendingUndo(run)) {
    run.cause = code
    delete run.error
    run.status = 'compensating'
    await queue(db,run)
  } else if (run.cancelled && run.commands.some(committedEffect))
    failed(run,'IRREVERSIBLE',false,true)
  else if (run.cancelled) run.status = 'cancelled'
  else failed(run,code,false,false)
  if (run.cancelled || run.status === 'compensating' || run.status === 'failed' && !run.error?.retryable)
    await db.workflows.closeSignals(run.id)
  await db.workflows.save(run)
}

// A new Job lease cannot reset the business budget or resolve an uncertain provider call.
export async function stopInterrupted(db: Transaction, run: Run) {
  const exhausted = exhaustedInterruptions(run)
  if (exhausted.some(a => a.key.startsWith('undo:') || run.commands.some(c => c.key === a.key && c.mode === 'local'))) {
    run.error = { code: 'ACTION_FAILED',retryable: false,outcome: 'rolledBack' }
    if (run.status !== 'compensating') run.cause = 'ACTION_FAILED'
  }
  if (!exhausted.length && !run.commands.some(c => c.mode === 'external' && c.entered && !c.done)) return false
  await stop(db,run,'ACTION_FAILED',run.status === 'compensating')
  return true
}

function attemptKey(task: Task, undo: boolean) {
  return (undo ? 'undo:' : '') + task.command.key
}
export async function bounded<T>(signal: AbortSignal, work: () => Promise<T>) {
  signal.throwIfAborted()
  let abort!: () => void
  const interrupted = new Promise<never>((_,reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort',abort,{ once: true })
  })
  try { return await Promise.race([work(),interrupted]) }
  finally { signal.removeEventListener('abort',abort) }
}

export async function resume(services: Services, id: string, ctx: JobHandlerContext) {
  const change = <T>(work: (db: Transaction, run: Run) => Promise<T>) =>
    transaction(services,async db => work(db,await locked(db,id,ctx)))
  let undo = false

  async function turn() {
    const initial = await change(async (db,run) => {
      undo = run.status === 'compensating'
      if (await stopInterrupted(db,run)) return
      for (const attempt of run.attempts) if (attempt.outcome === 'entered') attempt.outcome = 'interrupted'
      // A sibling may have durably failed before the previous worker died at the join.
      // Never redispatch that effect merely because a different branch was interrupted.
      if (run.error) {
        if (run.error.code !== 'RETRY') {
          await stop(db,run,run.error.code,undo)
          return
        }
        delete run.error
        await queue(db,run,Date.now() + 1000)
        await db.workflows.save(run)
        return
      }
      return { run, ...await authority(services,db,run) }
    })
    if (!initial) return
    const { run, actor, definition } = initial
    const registry = catalog(services,definition,actor)
    const control = AbortSignal.any([ctx.signal,AbortSignal.timeout(30000)])
    let tasks: Task[], output: unknown
    if (undo) {
      const command = pendingUndo(run)
      if (!command?.undo) throw new Incompatible()
      tasks = [{ command, input: command.undo.input, local: registry.operation(command.undo.name) }]
    } else {
      try {
        const next = await bounded(control,() => plan(run,definition,registry,control))
        tasks = next.tasks
        output = next.output
      } catch (error) {
        if (error instanceof Blocked || error instanceof Incompatible || ctx.signal.aborted) throw error
        return change((db,state) => stop(db,state,'WORKFLOW_FAILED'))
      }
    }

    // Admit the frontier before dispatch. One delivery owns all branches until their join.
    const ready = await change(async (db,state) => {
      // A child access decision made during planning cannot survive a grant change.
      if (digest((await authority(services,db,state)).actor) !== digest(actor)) throw new Blocked()
      ctx.signal.throwIfAborted()
      state.commands = run.commands
      state.attempts = run.attempts
      if (!tasks.length) {
        state.status = 'succeeded'
        state.output = output
        state.job = null
        await db.workflows.save(state)
        return []
      }
      const actions = tasks.filter(task => !task.wait)
      let due = Infinity, matched = false
      for (const { command, wait } of tasks) {
        if (!wait) continue
        command.due ??= Date.now() + wait.ms
        const winner = wait.token
          ? await db.workflows.arm(wait.token,id,command.key,command.due)
          : Date.now() >= command.due ? { kind: 'elapsed' } : undefined
        if (winner) {
          command.result = wait.token ? winner : null
          command.done = matched = true
        } else due = Math.min(due,command.due)
      }
      if (!actions.length) {
        state.status = matched ? 'queued' : 'waiting'
        await queue(db,state,matched ? Date.now() : due)
      } else {
        state.status = undo ? 'compensating' : 'running'
        for (const task of actions) {
          state.attempts.push({ key: attemptKey(task,undo), job: ctx.executionId, deliveryAttempt: ctx.attempt,
            started: Date.now(), outcome: 'entered' })
          if (task.remote) task.command.entered = true
        }
      }
      if (state.attempts.length > 1024) throw new RangeError('Workflow attempts exhausted.')
      // Preserve room for all results and prepared undo data before invoking new effects.
      const bytes = Buffer.byteLength(encode(state,2097152))
      if (bytes + actions.length * 65536 + actions.filter(task => task.undo).length * 65536 > 2000000)
        throw new RangeError('Workflow history exhausted.')
      await db.workflows.save(state)
      return actions
    })
    if (!ready.length) return

    async function settle(db: Transaction, state: Run, task: Task, error?: { value: unknown }) {
      const key = attemptKey(task,undo)
      const attempt = state.attempts.slice().reverse().find(a => a.key === key)
      if (!attempt || attempt.job !== ctx.executionId || attempt.deliveryAttempt !== ctx.attempt) throw new Stale()
      if (error) {
        const mode = task.command.mode
        const count = state.attempts.filter(a => a.key === key).length
        const denied = error.value instanceof Blocked || isOperationError(error.value) && error.value.code === 'RECORD_ACCESS_DENIED'
        const retry = !denied && mayRetry(mode,transient(error.value),count)
        // Safe redelivery with the same key does not prove that the provider rejected the request.
        attempt.outcome = task.remote ? 'unknown' : 'rolledBack'
        const code = denied ? 'ACCESS_DENIED' : retry ? 'RETRY' : 'ACTION_FAILED'
        if (!task.remote && !retry) state.cause = code
        if (!state.error || state.error.code === 'RETRY' || denied ||
          !task.remote && !retry && state.error.outcome === 'unknown')
          state.error = { code, retryable: retry, outcome: attempt.outcome }
      } else attempt.outcome = 'completed'

      if (state.attempts.some(a => a.outcome === 'entered')) return db.workflows.save(state)
      if (state.error && state.error.code !== 'RETRY') return stop(db,state,state.error.code,undo)
      const retry = state.error?.code === 'RETRY'
      delete state.error
      if (undo && !pendingUndo(state)) {
        if (state.commands.some(c => committedEffect(c) && !c.undo)) {
          failed(state,'IRREVERSIBLE',false,true)
        } else {
          state.status = 'compensated'
          state.job = null
        }
      } else {
        state.status = undo ? 'compensating' : 'queued'
        const count = state.attempts.filter(a => a.key === key).length
        await queue(db,state,Date.now() + (retry ? 1000 * 2 ** Math.min(count-1,4) : 0))
      }
      await db.workflows.save(state)
    }

    const results = await Promise.allSettled(ready.map(async task => {
      try {
        ctx.signal.throwIfAborted()
        if (task.local) {
          await local(services,id,ctx,task,undo,(db,state) => settle(db,state,task),actor)
        } else {
          const remote = task.remote!
          const signal = AbortSignal.any([ctx.signal,AbortSignal.timeout(remote.timeoutMs ?? 30000)])
          const input = task.input
          const value = await bounded(signal,() => remote.run({ input, key: digest([id,task.command.key]),signal }))
          const result = JSON.parse(encode(remote.output.parse(value)))
          await change(async (db,state) => {
            const command = state.commands.find(c => c.key === task.command.key)!
            Object.assign(command,{ result, done: true })
            await settle(db,state,task)
          })
        }
      } catch (value) {
        if (value instanceof Stale || ctx.signal.aborted) throw value
        // Re-read under lock before classifying a lost commit response or failed afterCommit callback.
        await change(async (db,state) => {
          const saved = state.commands.find(c => c.key === task.command.key)!
          if (undo ? saved.undo?.released : saved.done) return
          await settle(db,state,task,{ value })
        })
      }
    }))
    const failure = results.find(item => item.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }

  try { await turn() }
  catch (error) {
    if (error instanceof Stale) return
    if (ctx.signal.aborted) throw ctx.signal.reason
    if (error instanceof Blocked || error instanceof Incompatible || error instanceof RangeError || error instanceof TypeError) {
      const code = error instanceof Blocked ? 'ACCESS_DENIED' : error instanceof Incompatible ? 'INCOMPATIBLE' : 'LIMIT'
      try { await change((db,run) => stop(db,run,code,undo)) }
      catch (reason) { if (!(reason instanceof Stale)) throw reason }
      return
    }
    throw new JobError('Workflow delivery interrupted.',{ retryable: true,code: 'WORKFLOW_DELIVERY' })
  }
}
