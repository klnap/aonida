import type { TrustedActor, AppEvent, InputParser, Operation } from 'aonida/internal'
import type { MachineAccess } from '../auth/authorization.js'

export interface Step<I, O> {
  readonly name: string
  readonly mode: 'idempotent' | 'external'
  readonly input: InputParser<I>
  readonly output: InputParser<O>
  readonly revision?: string
  readonly timeoutMs?: number
  run(args: { input: I; key: string; signal: AbortSignal }): Promise<O>
}
export interface Workflow<N extends string, I, O> {
  readonly name: N
  readonly version: number
  /** Pin closure, parser and dependency changes that cannot be inferred from function source. */
  readonly revision?: string
  readonly input: InputParser<I>
  readonly output?: InputParser<O>
  readonly access: Operation<I,O>['access']
  readonly signals?: readonly { readonly event: AppEvent<any>; readonly field: string }[]
  readonly system?: { readonly access: MachineAccess; readonly event?: AppEvent<I>; readonly scheduleInput?: I }
  run(args: { input: I; step: Steps }): Promise<O>
}
export type AnyWorkflow = Workflow<string, any, any>
export interface Steps {
  run<I,O,C>(key: string, action: Operation<I,O>, input: NoInfer<I>, options?: {
    compensate: Operation<C,unknown>
    prepare: (result: NoInfer<O>, input: NoInfer<I>) => NoInfer<C>
  }): Promise<O>
  run<I,O>(key: string, action: Step<I,O>, input: NoInfer<I>): Promise<O>
  parallel<const T extends readonly unknown[]>(key: string, branches: {
    [K in keyof T]: (branch: Steps) => Promise<T[K]>
  }): Promise<T>
  workflow<I,O>(key: string, definition: Workflow<string,I,O>, input: NoInfer<I>): Promise<O>
  waitForEvent<P,K extends Extract<keyof P,string>>(key: string, event: AppEvent<P>,
    match: { field: K; equals: NoInfer<P[K]>; timeoutMs: number }): Promise<{ kind: 'event'; payload: P } | { kind: 'timeout' }>
  sleep(key: string, ms: number): Promise<void>
}

type Result<W> = W extends Workflow<string,any,infer O> ? O : never
type Input<W> = W extends Workflow<string,infer I,any> ? I : never
declare const result: unique symbol
export type RunId<O> = string & { readonly [result]: O }
export type WorkflowSnapshot<O> = { id: RunId<O>; name: string; version: number; attempts: number; completed: number } & (
  | { status: 'queued' | 'running' | 'waiting' | 'compensating' | 'cancelled' | 'compensated' }
  | { status: 'succeeded'; output: O }
  | { status: 'failed' | 'compensationFailed'; code: string; outcome: 'notStarted' | 'rolledBack' | 'committed'; retryable: boolean }
  | { status: 'reconcile'; pending: readonly string[]; code: string; outcome: 'unknown'; retryable: false }
)
type Request = { actor: TrustedActor }
export interface Workflows<W extends AnyWorkflow = AnyWorkflow> {
  start<N extends W['name']>(name: N, input: Input<string extends W['name'] ? W : Extract<W,{ name: NoInfer<N> }>>,
    options: Request & { idempotencyKey?: string }): Promise<RunId<Result<string extends W['name'] ? W : Extract<W,{ name: N }>>>>
  start<D extends W>(definition: D, input: NoInfer<Input<D>>, options: Request & { idempotencyKey?: string }): Promise<RunId<Result<D>>>
  get<O>(id: RunId<O>, options: Request): Promise<WorkflowSnapshot<O> | null>
  wait<O>(id: RunId<O>, options: Request & { timeoutMs: number; signal?: AbortSignal }): Promise<WorkflowSnapshot<O>>
  cancel<O>(id: RunId<O>, options: Request): Promise<WorkflowSnapshot<O>>
  retry<O>(id: RunId<O>, options: Request): Promise<WorkflowSnapshot<O>>
  reconcile<O>(id: RunId<O>, options: Request & { key: string; evidence: string } &
    ({ outcome: 'committed'; output: unknown } | { outcome: 'noEffect' })): Promise<WorkflowSnapshot<O>>
}

const identifier = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/
function validate(definition: AnyWorkflow | Step<any,any>) {
  if (typeof definition?.name !== 'string' || definition.name.length > 100 || !identifier.test(definition.name) ||
    typeof definition.input?.parse !== 'function' || typeof definition.run !== 'function' ||
    definition.output !== undefined && typeof definition.output?.parse !== 'function' ||
    definition.revision !== undefined && (typeof definition.revision !== 'string' || !definition.revision.length || definition.revision.length > 120))
    throw new TypeError('Expected a stable dotted name, schemas and handler.')
}
export function defineStep<I,O>(step: Step<I,O>): Step<I,O> {
  validate(step)
  if (!['external','idempotent'].includes(step.mode) || !step.output ||
    step.timeoutMs !== undefined && (!Number.isSafeInteger(step.timeoutMs) || step.timeoutMs < 1 || step.timeoutMs > 60000))
    throw new TypeError('Declare a bounded external or idempotent Step with an output schema.')
  return Object.freeze({ ...step })
}
export function defineWorkflow<const N extends string,I,O>(workflow: Workflow<N,I,O>): Workflow<N,I,O> {
  validate(workflow)
  if (!Number.isSafeInteger(workflow.version) || workflow.version < 1 || !workflow.access?.permission ||
      workflow.system && (!workflow.system.access || !Array.isArray(workflow.system.access.permissions) ||
        workflow.system.event && !workflow.system.event.durable))
    throw new TypeError('Declare a positive workflow version and explicit access.')
  if (workflow.signals?.some(entry => !entry.event?.durable || !/^[a-zA-Z][a-zA-Z0-9_]{0,80}$/.test(entry.field)))
    throw new TypeError('Workflow signals require durable events and stable fields.')
  return Object.freeze({ ...workflow,
    ...(workflow.signals && { signals: Object.freeze(workflow.signals.map(entry => Object.freeze({ ...entry }))) }),
    ...(workflow.system && { system: Object.freeze({ ...workflow.system, access: Object.freeze({
      ...workflow.system.access, permissions: Object.freeze([...workflow.system.access.permissions]),
      models: workflow.system.access.models === '*' ? '*' : Object.freeze([...workflow.system.access.models]),
      locales: workflow.system.access.locales === '*' ? '*' : Object.freeze([...workflow.system.access.locales]),
    }) }) }),
    access: Object.freeze({ ...workflow.access,
    ...(workflow.access.additionalPermissions && { additionalPermissions: Object.freeze([...workflow.access.additionalPermissions]) }) }) })
}
/** Only explicitly classified, safe failures can request a business retry. */
export class WorkflowRetry extends Error {
  constructor() { super('Transient workflow failure') }
}
