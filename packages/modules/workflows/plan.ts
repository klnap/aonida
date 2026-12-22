import type { Operation, AppEvent } from 'aonida/internal'
import type { Steps, AnyWorkflow } from './contracts.js'
import { Step } from './contracts.js'
import { commandKey, digest, encode, schemaIdentity, Incompatible, type Command, type Run } from './journal.js'

type Action = Operation<any,any>
export interface Catalog {
  bind?<T>(definition: AnyWorkflow, work: () => T): T
  operation(value: Action | string): Action
  child(value: AnyWorkflow): void
  signal(event: AppEvent<any>, field: string): void
}
export interface Task {
  command: Command
  input?: unknown
  local?: Action
  remote?: Step<any,any>
  undo?: { compensate: Action; prepare: (result: any, input: any) => unknown }
  wait?: { ms: number; token?: string }
}

const suspend = Symbol('suspended')
const copy = <T>(value: T): T => JSON.parse(encode(value))
function duration(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2592000000) throw new RangeError('Invalid workflow delay.')
  return ms
}

// Walk only the recorded prefix plus one frontier. No business actions are dispatched during planning.
export async function plan(run: Run, workflow: AnyWorkflow, catalog: Catalog, signal: AbortSignal) {
  const tasks: Task[] = []
  const seen = new Set<string>()
  const existing = new Map(run.commands.map(command => [command.key,command]))
  // During reconciliation the worker has not resumed past this frontier yet.
  // A later command (including $return) proves that a frame already consumed a receipt.
  const frontier = run.status === 'reconcile' ? new Map<string,Command>() : undefined
  if (frontier) for (const command of run.commands) {
    const path = JSON.parse(command.key).slice(0,-1)
    frontier.set(JSON.stringify(path),command)
  }
  const additions: Command[] = []
  let invalid = false

  async function frame<T>(owner: AnyWorkflow, path: string[], body: (steps: Steps) => Promise<T>): Promise<T> {
    const bind = <R>(work: () => R) => catalog.bind ? catalog.bind(owner, work) : work()
    let position = 0, closed = false, busy = false
    function record(label: string, mode: Command['mode'], details: unknown, end = false) {
      signal.throwIfAborted()
      const key = end ? JSON.stringify([...path,label]) : commandKey(path,label)
      const spec = digest([mode,details])
      const previous = existing.get(key)
      if (seen.has(key) || seen.size >= 256 || previous && (previous.spec !== spec || previous.position !== position))
        throw new Incompatible()
      seen.add(key)
      const command = previous ?? { key, position, mode, spec }
      if (!previous) additions.push(command)
      position++
      return command
    }
    function dispatch(task: Task) {
      if (task.command.done) {
        if (frontier?.get(JSON.stringify(path)) === task.command) throw suspend
        return copy(task.command.result)
      }
      tasks.push(task)
      throw suspend
    }
    // A catch/finally in consumer code cannot turn suspension into a successful return.
    async function guarded<R>(work: () => R | Promise<R>): Promise<R> {
      if (closed || busy) { invalid = true; throw new Incompatible() }
      busy = true
      try { return await work() }
      catch (error) {
        closed = true
        if (error !== suspend) invalid = true
        throw error
      } finally { busy = false }
    }
    const steps: Steps = {
      run(label: string, action: Action | Step<any,any>, value: unknown, options?: Task['undo']) {
        return guarded(() => {
          const input = copy(value)
          if ('mode' in action) {
            if (options) throw new Incompatible()
            const remote = Step(action)
            const command = record(label, remote.mode, [remote.name, remote.revision ?? '', String(remote.run), schemaIdentity(remote.input,'input'), schemaIdentity(remote.output,'output'), input])
            return dispatch({ command, remote: { ...remote, run: args => bind(() => remote.run(args)) }, input: command.done ? undefined : copy(remote.input.parse(input)) })
          }
          const local = catalog.operation(action)
          const compensate = options && catalog.operation(options.compensate)
          const command = record(label, 'local', [local.name, input, compensate?.name ?? null, String(options?.prepare)])
          return dispatch({ command, local, input, ...(options && compensate && { undo: { compensate, prepare: (result: unknown, input: unknown) => bind(() => options.prepare(result, input)) } }) })
        })
      },
      workflow(label, definition, input) {
        return guarded(async () => {
          catalog.child(definition)
          const childInput = copy(definition.input.parse(copy(input)))
          record(label, 'frame', ['child', definition.name, definition.version, childInput])
          return frame(definition, [...path,label], async step => {
            const result = await definition.run({ input: childInput, step })
            return definition.output ? definition.output.parse(result) : result
          })
        })
      },
      parallel<Ts extends readonly unknown[]>(label: string, branches: { [K in keyof Ts]: (branch: Steps) => Promise<Ts[K]> }) {
        return guarded(async () => {
          if (!branches.length || branches.length > 8) throw new RangeError('Expected one to eight branches.')
          record(label,'frame',['fork', branches.length])
          const settled = await Promise.allSettled(branches.map((branch, i) => frame(owner, [...path,label,String(i)], branch)))
          const failure = settled.find(item => item.status === 'rejected' && item.reason !== suspend)
          if (failure?.status === 'rejected') throw failure.reason
          if (settled.some(item => item.status === 'rejected')) throw suspend
          return settled.map(item => (item as PromiseFulfilledResult<unknown>).value) as unknown as Ts
        })
      },
      waitForEvent(label, event, match) {
        return guarded(() => {
          catalog.signal(event, match.field)
          if (!['string','number','boolean'].includes(typeof match.equals)) throw new TypeError('Use a scalar correlation token.')
          const token = digest([event.name, match.field, match.equals])
          const ms = duration(match.timeoutMs)
          const command = record(label,'event',[token,ms])
          const result = dispatch({ command, wait: { ms, token } }) as { kind: 'event'; payload: unknown } | { kind: 'timeout' }
          return result.kind === 'event' ? { kind: 'event' as const, payload: event.schema.parse(result.payload) } : result
        })
      },
      sleep(label, ms) {
        return guarded(() => { dispatch({ command: record(label,'sleep',duration(ms)), wait: { ms } }) })
      },
    }
    try {
      const result = await bind(() => body(steps))
      if (closed || busy) throw new Incompatible()
      record('$return', 'frame', ['end', result],true)
      return result
    } finally { closed = true }
  }
  let output: unknown
  try {
    output = await frame(workflow, [], async step => {
      const result = await workflow.run({ input: copy(run.input), step })
      return workflow.output ? workflow.output.parse(result) : result
    })
    encode(output)
  } catch (error) {
    if (error !== suspend) throw error
  }
  if (invalid || tasks.length > 8 || run.commands.some(command => !seen.has(command.key))) throw new Incompatible()
  run.commands.push(...additions)
  return { tasks, output }
}
