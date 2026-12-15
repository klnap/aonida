// Stage 07 consumer experiment only. No package exports or production registration.
import type { Actor, Event, InputParser, Module, Operation } from 'aonida'

type Access = Operation<unknown, unknown>['access']
export type Step<I, O> = {
  readonly name: string
  readonly mode: 'idempotent' | 'external'
  readonly input: InputParser<I>
  readonly output: InputParser<O>
  run(args: { input: I; key: string; signal: AbortSignal }): Promise<O>
}
export function defineStep<I, O>(step: Step<I, O>): Step<I, O> { return Object.freeze(step) }

export type Workflow<N extends string, I, O> = {
  readonly name: N
  readonly version: number
  readonly input: InputParser<I>
  readonly output?: InputParser<O>
  readonly access: Access
  run(args: { input: I; step: Steps }): Promise<O>
}
export function defineWorkflow<const N extends string, I, O>(definition: Workflow<N, I, O>) {
  if (!Number.isSafeInteger(definition.version) || definition.version < 1) throw new RangeError('Invalid workflow version')
  return Object.freeze(definition)
}

export interface Steps {
  run<I, O, C>(key: string, action: Operation<I, O> | Step<I, O>, input: NoInfer<I>, options?: {
    compensate: Operation<C, unknown>
    prepare: (result: NoInfer<O>, input: NoInfer<I>) => NoInfer<C>
  }): Promise<O>
  parallel<const T extends readonly unknown[]>(key: string, branches: {
    [K in keyof T]: (branch: Steps) => Promise<T[K]>
  }): Promise<T>
  workflow<I, O>(key: string, definition: Workflow<string, I, O>, input: NoInfer<I>): Promise<O>
  waitForEvent<P, K extends Extract<keyof P, string>>(key: string, event: Event<P>,
    match: { field: K; equals: NoInfer<P[K]>; timeoutMs: number }): Promise<{ kind: 'event'; payload: P } | { kind: 'timeout' }>
  sleep(key: string, ms: number): Promise<void>
}

type Definition = Workflow<string, any, any>
export type Contribution = Module & { readonly workflows?: readonly Definition[] }
type Result<W> = W extends Workflow<string, any, infer O> ? O : never
type Input<W> = W extends Workflow<string, infer I, any> ? I : never
declare const result: unique symbol
export type RunId<O> = string & { readonly [result]: O }
type Snapshot<O> = { id: RunId<O> } & (
  | { status: 'queued' | 'running' | 'waiting' | 'compensating' | 'cancelled' | 'compensated' }
  | { status: 'succeeded'; output: O }
  | { status: 'failed' | 'compensationFailed'; code: string; outcome: 'rolledBack' | 'committed'; retryable: boolean }
  | { status: 'reconcile'; code: string; outcome: 'unknown'; retryable: false }
)
type Request = { actor: Actor }
export interface Workflows<W extends Definition> {
  start<N extends W['name']>(name: N, input: Input<Extract<W, { name: NoInfer<N> }>>,
    options: Request & { idempotencyKey?: string }): Promise<RunId<Result<Extract<W, { name: N }>>>>
  start<D extends W>(definition: D, input: NoInfer<Input<D>>, options: Request & { idempotencyKey?: string }): Promise<RunId<Result<D>>>
  get<O>(id: RunId<O>, options: Request): Promise<Snapshot<O> | null>
  wait<O>(id: RunId<O>, options: Request & { timeoutMs: number; signal?: AbortSignal }): Promise<Snapshot<O>>
  cancel<O>(id: RunId<O>, options: Request): Promise<Snapshot<O>>
  retry<O>(id: RunId<O>, options: Request): Promise<Snapshot<O>>
}
type Registered<M> = M extends { readonly workflows: readonly (infer W extends Definition)[] } ? W : never
export type ProposedApp<M extends readonly Contribution[]> = { workflows: Workflows<Registered<M[number]>> }
