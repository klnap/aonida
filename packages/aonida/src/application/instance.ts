import { documentReads, guardEffects, inQuery, queryViolation, runQuery } from './query.js'
import { executionView, deactivate, withinApp } from './runtime.js'
import { tagFacade, type Tags } from './tags.js'
import { bindControlledWrite, businessActivity } from '../../../modules/content/controlled.js'
import { rateLimiter, BudgetExceeded, type Budget } from './rate-limit.js'
import { executeBusinessOperation } from './business.js'
import { iteratePages, type PaginationIterationOptions, type PaginationIterator, type IterationMode } from '@aonida/sdk'
import type { PaginationInput } from '@aonida/sdk/contracts'
import { normalizePagination } from '../models/pagination.js'
import { searchHighlights } from '../../../modules/content/search-highlights.js'
import type { ApplicationSearchInput, ApplicationSearchResult, GroupSearchInput, GroupSearchResult } from '../../../modules/content/search.js'
import type { AnyWorkflow, Workflows } from '../../../modules/workflows/contracts.js'
import { searchModels } from '../models/identity.js'
import { presentationQuery, sourceDocument, type PublicRead } from './presentation-query.js'
import { selectDocuments, type ConfiguredActions, type DocumentMethods } from './document-api.js'
import { isDeepStrictEqual } from 'node:util'
import { isOperationError, OperationError, ValidationError, validationIssuesFrom } from '../errors.js'
import type { TrustedActor } from '../contracts/actor.js'
import type { JobEnqueueOptions, JobExecution, JobScheduleInput, JobsAPI } from '../../../modules/jobs/jobs.js'
import type { LocalTransactionAPI, OperationContext } from '../../../modules/content/types.js'
import type { ActorResult } from '../../../modules/auth/authentication.js'
import type { AppConfig } from './config.js'
import { createAppResources } from './lifecycle.js'
import type { AppResources } from './lifecycle.js'
import type { AppServices } from './app-services.js'
import type { Logger } from '../logging.js'
import type { NotificationAPI } from '../../../modules/notifications/registry.js'
import type { ProjectAPI } from '../../../modules/localization/localization.js'
import type { TranslationAPI } from '../../../modules/localization/translation.js'
import type { StorageAdapter, StorageAPI, StorageInstances } from '../providers/storage/types.js'
import type { EmailService } from '../providers/email/index.js'
import type { Authentication } from '../../../modules/auth/authentication.js'
import type { OperationAccess } from '../../../modules/auth/authorization.js'
import { bindOwnerExecution } from '../database/postgres/owner-stores.js'
import { authorizeAccess } from '../../../modules/auth/authorization.js'
import { importExportAuthorization } from '@aonida/modules/content-transfer'
import type { ImportExportAPI } from '../../../modules/content-transfer/contracts.js'
import type { ModuleResolver } from '../models/types.js'
import { authorizeMediaAccess } from '../../../modules/auth/management-policy.js'
import { allSecretFieldPermissions } from '../../../modules/auth/field-access.js'
import { authorizeApplicationDocument } from '../../../modules/auth/application-documents.js'
import { actorOperationContext } from '../../../modules/auth/operation-context.js'

type ContextInput<T> = T extends object ? Omit<T, 'context'> : T
type BoundService<T> = {
  readonly [K in keyof T]: T[K] extends (input: infer I) => infer O ? (input: ContextInput<I>) => O : never
}

export interface AppContext {
  /** Cooperative cancellation for an Operation participating in a workflow turn. */
  readonly signal?: AbortSignal
  readonly correlationId?: string
  /** The application instance for this execution. Its identity is framework-owned, never caller supplied. */
  readonly app: App
  readonly user?: Readonly<{ id: string; name: string; email: string; firstName?: string; lastName?: string }>
  readonly actor: TrustedActor
  readonly locale?: string
  readonly history: {
    append(entry: { resource: { model: string; id: string }; action: string }): Promise<void>
  }
  readonly documents: BoundService<Omit<LocalTransactionAPI, 'participate' | 'hasRecordAccess'>>
}

export type InputParser<Input = unknown> = import('zod').ZodType<Input>
export interface AppEvent<Input> { readonly durable?: boolean; readonly name: string; readonly schema: InputParser<Input> }
export interface AppEventContext<Input> { readonly correlationId?: string; readonly eventId?: string; readonly signal?: AbortSignal; readonly payload: Input; readonly app: App; readonly actor?: TrustedActor }

export type Event<Input> = AppEvent<Input>
export function Event<const Name extends string, Parser extends InputParser<unknown>>(event: { readonly name: Name; readonly durable?: boolean; readonly schema: Parser }): AppEvent<ReturnType<Parser['parse']>> & { readonly name: Name } {
  if (typeof event.schema?.parse !== 'function' || 'input' in event) throw new TypeError('Declare an event with a Zod schema.')
  if (!/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(event.name)) throw new TypeError('Event names must be stable dotted identifiers.')
  return Object.freeze({ name: event.name, schema: event.schema, ...(event.durable && { durable: true }) }) as AppEvent<ReturnType<Parser['parse']>> & { readonly name: Name }
}

interface OperationPolicy<Input, Output> {
  readonly management?: boolean
  readonly rateLimit?: Budget
  readonly idempotent?: boolean
  authorizeReplay?(args: { input: Input; result: Output; actor: TrustedActor; documents: Pick<AppContext['documents'], 'findById'> }): Promise<boolean> | boolean
}

export interface OperationBase<Input, Output, Raw> extends OperationPolicy<Input, Output> {
  readonly kind: 'query' | 'mutation'
  /** All effects, including hooks and nested Operations, participate in the local transaction. */
  readonly workflow?: 'transactional'
  readonly revision?: string
  readonly name: string
  readonly input: import('zod').ZodType<Input, Raw>
  readonly access: OperationAccess
}

type Handler<Input, Result> = {
  run(args: { readonly input: Input; readonly app: App; readonly ctx: AppContext }): Promise<Result> | Result
}

/** A handler may return a different type only when a schema parses it before commit. */
export type Operation<Input, Output, Raw = unknown, Result = Output> = OperationBase<Input, Output, Raw> & (
  | (Handler<Input, Output> & { readonly output?: never })
  | (Handler<Input, Result> & { readonly output: InputParser<Output> })
)

type Declaration<P extends InputParser, Name extends string, Output, Result> =
  OperationPolicy<P['_output'], NoInfer<Output>> & {
    readonly name?: Name
    readonly workflow?: 'transactional'
    readonly revision?: string
    readonly input: P
    readonly access: OperationAccess
    readonly run: (args: { readonly input: P['_output']; readonly app: App; readonly ctx: AppContext }) => Promise<Result> | Result
  }

function operationKind<K extends Operation<unknown, unknown>['kind']>(kind: K) {
  // The handler supplies schema input. Callers and replay authorization see parsed output.
  function declare<P extends InputParser, S extends InputParser, const N extends string = ''>(
    operation: Declaration<P, N, S['_output'], NoInfer<S['_input']>> & { readonly output: S },
  ): Operation<P['_output'], S['_output'], P['_input'], S['_input']> & { readonly kind: K; readonly name: N; readonly input: P; readonly output: S }
  function declare<P extends InputParser, Output, const N extends string = ''>(
    operation: Declaration<P, N, Output, Output> & { readonly output?: never },
  ): Operation<P['_output'], Output, P['_input']> & { readonly kind: K; readonly name: N; readonly input: P }
  function declare(operation: Declaration<InputParser, string, unknown, unknown> & { readonly output?: InputParser }) {
    if (kind === 'query' && (operation.idempotent || operation.authorizeReplay)) throw new TypeError('Only mutations support idempotency.')
    if (operation.name !== undefined && !/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(operation.name)) throw new TypeError('Operation names must be stable dotted identifiers.')
    const access = Object.freeze({ ...operation.access,
      ...(operation.access.additionalPermissions ? { additionalPermissions: Object.freeze([...operation.access.additionalPermissions]) } : {}),
    })
    return Object.freeze({ ...operation, kind, name: operation.name ?? '', access })
  }
  return declare
}
export const Operation = Object.freeze({ query: operationKind('query'), mutation: operationKind('mutation') })

/** Execute and validate an operation result without exposing potentially sensitive output values in validation errors. */
export async function invokeOperation<Input, Output>(operation: Operation<Input, Output>, args: { readonly input: Input; readonly app: App; readonly ctx: AppContext }): Promise<Output> {
  let result: Output
  try { result = await operation.run(args) }
  catch (cause) {
    if (isOperationError(cause)) throw cause
    const cancelled = cause instanceof Error && cause.name === 'AbortError'
    throw new OperationError(cancelled ? 'CANCELLED' : 'OPERATION_FAILED',
      cancelled ? 'Operation cancelled.' : 'The operation handler failed.',
      { cause, operation: operation.name, outcome: 'unknown' })
  }
  if (!operation.output) return result
  try { return await operation.output.parseAsync(result) }
  catch (cause) { throw new OperationError('INVALID_OPERATION_OUTPUT', `Operation "${operation.name}" returned a value that does not match its output schema.`, { cause, operation: operation.name }) }
}

// A parser may transform the wire value before the handler receives it.
type RequestInput<Input, Raw> = unknown extends Raw ? Input : Raw
type ExecutionOptions = { readonly actor?: unknown; readonly locale?: string; readonly idempotencyKey?: string }
type DocumentOptions = { readonly actor?: unknown }
type DocumentInput<K extends 'find' | 'create' | 'count' | 'findOne' | 'findById' | 'aggregate'> = K extends 'aggregate'
  ? PublicRead<Parameters<AppContext['documents']['aggregate']>[0]>
  : K extends 'create' ? Omit<Parameters<AppContext['documents'][K]>[0], 'id'> : PublicRead<Parameters<AppContext['documents'][K]>[0]>
interface ModelActions {
  get(input: PublicRead<Parameters<AppContext['documents']['get']>[0]>, options?: DocumentOptions): ReturnType<LocalTransactionAPI['get']>
  getSingletonIdentity(input: Parameters<AppContext['documents']['getSingletonIdentity']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['getSingletonIdentity']>
  getTranslationCounts(input: Parameters<AppContext['documents']['getTranslationCounts']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['getTranslationCounts']>
  getLocalization(input: Parameters<AppContext['documents']['getLocalization']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['getLocalization']>
  getTranslations(input: Parameters<AppContext['documents']['getTranslations']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['getTranslations']>
  getLifecycleMetadata(input: Parameters<AppContext['documents']['getLifecycleMetadata']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['getLifecycleMetadata']>
  findRevisions(input: Parameters<AppContext['documents']['findRevisions']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['findRevisions']>
  findRevision(input: Parameters<AppContext['documents']['findRevision']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['findRevision']>
  update(input: Parameters<AppContext['documents']['update']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['update']>
  delete(input: Parameters<AppContext['documents']['delete']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['delete']>
  createLocale(input: Parameters<AppContext['documents']['createLocale']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['createLocale']>
  publish(input: Parameters<AppContext['documents']['publish']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['publish']>
  publishAll(input: Parameters<AppContext['documents']['publishAll']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['publishAll']>
  unpublish(input: Parameters<AppContext['documents']['unpublish']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['unpublish']>
  discardDraft(input: Parameters<AppContext['documents']['discardDraft']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['discardDraft']>
  deleteLocale(input: Parameters<AppContext['documents']['deleteLocale']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['deleteLocale']>
  restoreTrash(input: Parameters<AppContext['documents']['restoreTrash']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['restoreTrash']>
  previewRevisionRestore(input: Parameters<AppContext['documents']['previewRevisionRestore']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['previewRevisionRestore']>
  restoreRevision(input: Parameters<AppContext['documents']['restoreRevision']>[0], options?: DocumentOptions): ReturnType<LocalTransactionAPI['restoreRevision']>
}
export interface AppAPI extends ModelActions {
  paginate<const P extends PaginationInput | undefined = undefined>(
    input: Omit<DocumentInput<'find'>, 'pagination'> & { readonly select?: Readonly<Record<string, true>>; readonly pagination?: P },
    options?: DocumentOptions & PaginationIterationOptions,
  ): PaginationIterator<import('../../../modules/content/types.js').LocalDocument, IterationMode<P>>
  count(input: DocumentInput<'count'>, options?: DocumentOptions): ReturnType<LocalTransactionAPI['count']>
  aggregate(input: DocumentInput<'aggregate'>, options?: DocumentOptions): ReturnType<LocalTransactionAPI['aggregate']>
  findById(input: DocumentInput<'findById'>, options?: DocumentOptions): ReturnType<LocalTransactionAPI['findById']>
  findOne(input: DocumentInput<'findOne'>, options?: DocumentOptions): ReturnType<LocalTransactionAPI['findOne']>
  search(input: GroupSearchInput, options?: DocumentOptions): Promise<GroupSearchResult>
  search(input: ApplicationSearchInput, options?: DocumentOptions): Promise<ApplicationSearchResult>
  find(input: DocumentInput<'find'> & { readonly select?: Readonly<Record<string, true>> }, options?: DocumentOptions): ReturnType<LocalTransactionAPI['find']>
  create(input: DocumentInput<'create'>, options?: DocumentOptions): ReturnType<LocalTransactionAPI['create']>
  execute<Input, Output, Raw = unknown>(operation: Operation<Input, Output, Raw, unknown>, input: NoInfer<RequestInput<Input, Raw>>, options?: ExecutionOptions): Promise<Output>
  /** Named operations are resolved from validated module contributions; dynamic results are intentionally unknown. */
  execute(operationName: string, input: unknown, options?: ExecutionOptions): Promise<unknown>
}

const systemIdentity = Object.freeze({ type: 'system', id: 'system' } as const)
export interface AppAuth {
  readonly actor: TrustedActor | Readonly<{ type: 'worker'; id: string; initiatedBy?: string }> | typeof systemIdentity | undefined
  readonly user: AppContext['user']
  authenticate(request: Request, provider?: string): Promise<ActorResult>
  status(): ReturnType<Authentication['status']>
}
export type AppLocale = ProjectAPI & TranslationAPI
export type AppImportExport = Pick<ImportExportAPI, 'inspect'> & {
  validate(input: Omit<Parameters<ImportExportAPI['validate']>[0], 'authorization'>): ReturnType<ImportExportAPI['validate']>
  importFile(input: Omit<Parameters<ImportExportAPI['importFile']>[0], 'authorization' | 'context'>): ReturnType<ImportExportAPI['importFile']>
  exportFile(input: Omit<Parameters<ImportExportAPI['exportFile']>[0], 'authorization'>): ReturnType<ImportExportAPI['exportFile']>
}

export interface MediaUploadInput {
  readonly destination?: string
  readonly file: File
  readonly model?: string
  readonly data?: import('../../../modules/media/api.js').MediaUploadInput['data']
}

type NativeMedia = import('../../../modules/media/api.js').MediaAPI
type MediaInput<K extends keyof NativeMedia> = Omit<NonNullable<Parameters<NativeMedia[K]>[0]>, 'context'>
type MediaMethod<K extends keyof NativeMedia> = (input: MediaInput<K>, options?: DocumentOptions) => ReturnType<NativeMedia[K]>
export type Media = {
  [K in Exclude<keyof NativeMedia, 'upload' | 'deleteMany' | 'list' | 'reconcile'>]: MediaMethod<K>
} & {
  upload(input: MediaUploadInput, options?: DocumentOptions): ReturnType<NativeMedia['upload']>
  deleteMany(input: Parameters<NativeMedia['deleteMany']>[0], options?: DocumentOptions): ReturnType<NativeMedia['deleteMany']>
  list(input?: MediaInput<'list'>, options?: DocumentOptions): ReturnType<NativeMedia['list']>
  reconcile(input?: MediaInput<'reconcile'>, options?: DocumentOptions): ReturnType<NativeMedia['reconcile']>
}

export interface App {
  readonly tags: Tags
  withRequest<T>(request: Request, work: () => T | Promise<T>): Promise<T>
  readonly rateLimit: ReturnType<typeof rateLimiter>
  readonly cache: import('../providers/cache/application.js').ApplicationCache
  readonly modules: ModuleResolver<Record<string, unknown>>
  readonly api: AppAPI
  readonly auth: AppAuth
  readonly notifications: NotificationAPI
  readonly email: EmailService
  readonly media: Media
  /** Available only when the optional import/export module is registered. */
  readonly importExport?: AppImportExport
  /** Raw application objects, isolated from managed Media and private artifacts. */
  readonly storage: StorageAPI
  readonly locale: AppLocale
  readonly events: {
    /** In-process handlers complete before this promise resolves. Durable domain delivery remains transactionally owned by the Outbox. */
    emit<Input>(event: AppEvent<Input>, payload: NoInfer<Input>): Promise<void>
    on<Input>(event: AppEvent<Input>, handler: (context: AppEventContext<Input>) => void | Promise<void>, options?: { readonly id: string }): () => void
  }
  /** Durable jobs and recurring schedules. Queue execution remains optional and uses the configured database capability. */
  readonly workflows: Workflows
  readonly jobs: JobsAPI
  ready(): Promise<boolean>
  /** Process a bounded native job batch for a trusted worker or wakeup provider. */
  readonly processJobs: JobsAPI['processBatch']
  /** Process a bounded Outbox delivery batch for a trusted worker or wakeup provider. */
  processOutbox(input?: { limit?: number; signal?: AbortSignal }): ReturnType<NonNullable<import('../database/types.js').DatabaseAdapter['outbox']>['process']>
  readonly logger: Logger
  close(): Promise<void>
}

/** Private hooks used only by the `aonida/testing` composition entrypoint. */
export interface TestApplicationHooks {
  readonly queue?: JobsAPI
  readonly notify?: (real: NotificationAPI) => NotificationAPI
  readonly event?: <Input>(event: AppEvent<Input>, input: Input) => void
}

interface AppHost extends Omit<AppResources, 'startDelivery' | 'stopDelivery'> {
  readonly app: App
  readonly origin: string
  dispatch<T>(work: () => T | Promise<T>): Promise<T>
  runRequest<T>(actor: unknown, source: 'studio' | 'local-api', work: (actor: TrustedActor | undefined) => T | Promise<T>, correlationId?: string, request?: Request): Promise<T>
}

type StoreNames<C> = C extends { providers: { storage: infer S } } ? Extract<keyof S, string> | 'default' | 'media' : 'default' | 'media'
type ModuleJob<M> = M extends { readonly jobs: readonly (infer J)[] } ? J : never
type JobCall<J> = J extends { readonly name: infer N extends string; readonly input: { parse(value: unknown): infer I } }
  ? { readonly name: N; readonly input: I } : never
type RegisteredCall<C> = C extends { readonly modules: readonly (infer M)[] } ? JobCall<ModuleJob<M>> : never
type JobArgs<J, Tail extends unknown[]> = J extends { name: infer N; input: infer I } ? [name: N, input: I, ...Tail] : never
// Widened configurations retain the dynamic runtime contract.
type ConfiguredJobs<J extends { name: string; input: unknown }> = [J] extends [never] ? JobsAPI
  : string extends J['name'] ? JobsAPI
  : Omit<JobsAPI, 'enqueue' | 'schedule' | 'batch' | 'chain' | 'createSchedule'> & {
    enqueue(...args: JobArgs<J, [options?: JobEnqueueOptions]>): Promise<JobExecution>
    schedule(...args: JobArgs<J, [runAt: Date, options?: Omit<JobEnqueueOptions, 'runAt'>]>): Promise<JobExecution>
    batch(items: readonly J[]): ReturnType<JobsAPI['batch']>
    chain(items: readonly J[]): ReturnType<JobsAPI['chain']>
    createSchedule(input: J & Omit<JobScheduleInput, 'name' | 'input'>): ReturnType<JobsAPI['createSchedule']>
  }
type ModuleOperation<M> = M extends { readonly operations: readonly (infer O)[] } ? O : never
type RegisteredOperation<C> = C extends { readonly modules: readonly (infer M)[] } ? ModuleOperation<M> : never
// Structural inference over both handler variants can union the raw and parsed results.
export type OperationResult<O, Inferred> = O extends { readonly output: InputParser<infer Parsed> } ? Parsed : Inferred
type NamedExecution<O> = O extends Operation<infer Input, infer Output, infer Raw, unknown>
  ? { name: O['name']; input: RequestInput<Input, Raw>; output: OperationResult<O, Output> } : never
type ConfiguredExecution<C, Call extends { name: string; input: unknown; output: unknown } = NamedExecution<RegisteredOperation<C>>> =
  [Call] extends [never] ? Pick<AppAPI, 'execute'> : string extends Call['name'] ? Pick<AppAPI, 'execute'> : {
    execute<Input, Output, Raw = unknown>(operation: Operation<Input, Output, Raw, unknown>, input: NoInfer<RequestInput<Input, Raw>>, options?: ExecutionOptions): Promise<Output>
    execute<const N extends string>(name: N & (string extends N ? unknown : Call['name']),
      input: string extends N ? unknown : Extract<Call, { name: NoInfer<N> }>['input'],
      options?: ExecutionOptions): Promise<string extends N ? unknown : Extract<Call, { name: N }>['output']>
  }
type ModuleWorkflow<M> = M extends { readonly workflows: readonly (infer W extends AnyWorkflow)[] } ? W : never
type RegisteredWorkflow<C> = C extends { readonly modules: readonly (infer M)[] } ? ModuleWorkflow<M> : never
type ModuleAPIs<C> = C extends { readonly modules: readonly (infer M)[] }
  ? { readonly [D in M as D extends { readonly name: infer N extends string } ? N : never]:
      D extends { enabled: false } ? undefined :
      D extends { enabled: boolean } ? import('../models/module-definition.js').ModuleAPIOf<D> | undefined :
      import('../models/module-definition.js').ModuleAPIOf<D> }
  : 'modules' extends keyof C ? Record<string, unknown> : Record<never, never>
type NativeContext = Pick<App, 'auth' | 'tags' | 'media' | 'locale' | 'notifications' | 'email' | 'importExport'>
type RequestContext = NativeContext & { readonly request: Request }
export type AppInstance = Omit<App, keyof NativeContext | 'modules' | 'withRequest'> & {
  readonly services: Readonly<Record<string, unknown>>
  withRequest<T>(request: Request, work: (context: RequestContext) => T | Promise<T>): Promise<T>
  run<T>(work: (context: NativeContext) => T | Promise<T>): Promise<T>
}
export type ConfiguredApp<C> = Omit<AppInstance, 'services' | 'storage' | 'api' | 'jobs' | 'workflows'> & {
  readonly services: ModuleAPIs<C> & { readonly auth: { current(): AppAuth['actor'] }; readonly rbac: { permissions(): readonly string[] | undefined } }
  readonly workflows: Workflows<[RegisteredWorkflow<C>] extends [never] ? AnyWorkflow : RegisteredWorkflow<C>>
  readonly jobs: ConfiguredJobs<RegisteredCall<C>>
  readonly storage: StorageAPI<StoreNames<C>>
  readonly api: ConfiguredExecution<C> & ConfiguredActions<C, Omit<ModelActions, 'update' | 'delete' | 'get'>>
    & DocumentMethods<C, Pick<AppAPI, 'count' | 'aggregate' | 'findById' | 'findOne' | 'get' | 'paginate' | 'find' | 'create' | 'search' | 'update' | 'delete'>>
}
/** Compose a non-HTTP App. Authorized operations receive a transaction-bound context. */
export function createApp<const C extends AppConfig>(config: C, options?: { readonly root?: string; readonly production?: boolean; readonly developmentPort?: number; readonly startOutboxWorker?: boolean }): Promise<ConfiguredApp<C>>
export async function createApp(config: AppConfig, options: { readonly root?: string; readonly production?: boolean; readonly developmentPort?: number; readonly startOutboxWorker?: boolean } = {}): Promise<AppInstance> {
  const host = await createAppHost(config, options)
  try {
    const { modules, auth, tags, media, locale, notifications, email, importExport, ...instance } = host.app
    const context = Object.freeze({ auth, tags, media, locale, notifications, email, ...(importExport && { importExport }) })
    const services = Object.freeze(Object.fromEntries(
      host.services.modules.ordered.map(owner => [owner.name, modules.get(owner.name)]),
    ))
    return Object.freeze({
      ...instance, services,
      withRequest: <T>(request: Request, work: (context: RequestContext) => T | Promise<T>) =>
        host.app.withRequest(request, () => work(Object.freeze({ ...context, request }))),
      run: <T>(work: (context: NativeContext) => T | Promise<T>) => {
        const { execution } = host.services
        if (execution.current()?.transaction)
          return Promise.reject(new OperationError('INVALID_OPERATION', 'Background work cannot leave an active transaction.'))
        return execution.outside(() => host.dispatch(() => work(context)))
      },
    })
  } catch (error) {
    await host.close()
    throw error
  }
}

/** Internal server and worker entrypoints retain access to composed services without exposing them on public App. */
export async function createAppHost(config: AppConfig, options: { readonly root?: string; readonly production?: boolean; readonly developmentPort?: number; readonly startOutboxWorker?: boolean } = {}, testHooks?: TestApplicationHooks): Promise<AppHost> {
  let application!: App
  const durable = new Map<string, { name: string; run: (event: import('../../../modules/content/public/outbox.js').CustomDelivery, signal: AbortSignal) => Promise<void> }>()
  const resources = await createAppResources(config, { ...options, activeHandlers: () => [...durable.keys()], getApp: () => application,
    async deliverEvent(id, event, signal) {
      const listener = durable.get(id)
      if (!listener || listener.name !== event.name) throw new OperationError('INVALID_CONFIG', 'The durable event handler is unavailable.')
      await withinApp(application, () => listener.run(event, signal), application)
    },
  })
  const { services, authentication } = resources
  let lifecycle: 'active' | 'closing' | 'closed' = 'active'
  const executions = new Set<Promise<unknown>>()
  const jobShutdown = new AbortController()
  const moduleShutdown = new AbortController()
  let closing: Promise<void> | undefined
  const modules = services.moduleLifecycle
  const track = <T>(work: () => T | Promise<T>): Promise<T> => {
    if (lifecycle !== 'active') return Promise.reject(new OperationError('INVALID_OPERATION', 'The application is closing or closed.'))
    const pending = Promise.resolve().then(() => withinApp(application, work))
    executions.add(pending)
    void pending.finally(() => executions.delete(pending)).catch(() => undefined)
    return pending
  }
  const profiles = new WeakMap<TrustedActor, NonNullable<AppContext['user']>>()
  function profile(actor?: TrustedActor) {
    if (actor?.type !== 'user') return undefined
    let value = profiles.get(actor)
    if (!value) {
      value = Object.freeze({ id: actor.id, name: actor.name, email: actor.email, ...authentication.profileNames(actor) })
      profiles.set(actor, value)
    }
    return value
  }

  function actorContext(actor: TrustedActor, source: 'local-api' | 'studio', correlationId?: string) {
    const identity = actorOperationContext(actor, source,
      actor.type === 'user' ? undefined : allSecretFieldPermissions(services.schema.models, actor))
    return Object.freeze({ ...identity, correlationId: correlationId ?? services.execution.current()?.context.correlationId ?? crypto.randomUUID() })
  }
  const inActorScope = async <T>(actorInput: unknown, source: 'local-api' | 'studio', work: (actor: TrustedActor, context: OperationContext) => T | Promise<T>, correlationId?: string, request?: Request): Promise<T> => {
    const actor = await authentication.currentActor(actorInput)
    if (!actor) throw new OperationError('RECORD_ACCESS_DENIED', 'A current trusted actor is required for application execution.')
    const context = actorContext(actor, source, correlationId)
    const parent = services.execution.current()
    const transport = request ?? parent?.request
    const signal = transport?.signal ?? parent?.signal
    return services.execution.run({ actor, context, ...(transport && { request: transport }), ...(signal && { signal }) }, () => work(actor, context))
  }

  const runRequest: AppHost['runRequest'] = (actor, source, work, correlationId, request) => {
    if (actor === undefined) {
      if (source !== 'local-api') return Promise.reject(new OperationError('RECORD_ACCESS_DENIED', 'An authenticated actor is required for this request.'))
      return services.execution.run({ ...(request && { request, signal: request.signal }), context: { source: 'local-api', correlationId: correlationId ?? crypto.randomUUID() } }, () => work(undefined))
    }
    return inActorScope(actor, source, current => work(current), correlationId, request)
  }

  function execute<Input, Output>(operation: Operation<Input, Output>, rawInput: unknown, execution?: ExecutionOptions): Promise<Output>
  function execute(operationName: string, rawInput: unknown, execution?: ExecutionOptions): Promise<unknown>
  function execute(operationOrName: Operation<any, any> | string, rawInput: unknown, execution: ExecutionOptions = {}): Promise<any> {
    const active = services.execution.current()
    const actorInput = execution.actor ?? active?.actor
    if (!actorInput) return Promise.reject(new OperationError('RECORD_ACCESS_DENIED', 'An authenticated actor is required to execute this operation.'))
    const operation = services.modules.getOperation(operationOrName)
    if (active?.workflow && (!operation || operation.workflow !== 'transactional' || operation.access.humanOnly || operation.access.permission === 'human' || services.modules.getOperation(operation.name) !== operation))
      return Promise.reject(new OperationError('INVALID_OPERATION', 'Workflow Operations must be registered and transactional.'))
    if (!operation) return Promise.reject(new OperationError('OPERATION_NOT_FOUND', `Application operation "${typeof operationOrName === 'string' ? operationOrName : operationOrName.name}" is not registered.`))
    if (operation.kind === 'mutation' && inQuery()) return Promise.reject(queryViolation())
    const dispatch = () => executeResolved(operation, rawInput, execution, active?.locale)
    return operation.kind === 'query' ? runQuery(dispatch) : dispatch()
  }

  function executeResolved(operation: Operation<any, any>, rawInput: unknown, execution: ExecutionOptions, locale?: string) {
    const owner = services.modules.getOperation(operation.name) === operation ? modules.operationOwner(operation.name) : undefined
    const app = owner ? modules.view(owner) : application
    let input: unknown
    try { input = withinApp(application, () => operation.input.parse(rawInput), app) }
    catch (error) {
      const issues = validationIssuesFrom(error)
      const first = issues[0]
      return Promise.reject(new ValidationError(`Input for operation "${operation.name}" is invalid.`, {
        cause: error, validationIssues: issues, operation: operation.name, outcome: 'not_started',
        ...(first ? { validation: { path: first.path, reason: 'invalid', literalMessage: first.message } } : {}),
      }))
    }
    if ((operation.rateLimit || operation.idempotent || operation.management) && !owner)
      return Promise.reject(new OperationError('INVALID_OPERATION', 'Register this business operation in a module.'))
    const authorize = (actor: TrustedActor) => {
      const decision = authorizeAccess(actor, operation.access, operationAccessContext(input, execution.locale ?? locale))
      if (!decision.allowed || actor.type === 'machine' && actor.kind === 'publishable')
        throw new OperationError('RECORD_ACCESS_DENIED', decision.allowed ? 'Publishable credentials cannot execute operations.' : decision.reason)
    }
    const admit = operation.rateLimit ? async (actor: TrustedActor) => {
      authorize(actor)
      const budget = await rateLimiter(services.database, config.encryption?.namespace, 'operation:' + owner + ':' + operation.name)
        .consume({ ...operation.rateLimit!, key: actor.type + ':' + actor.id })
      if (!budget.allowed) throw new BudgetExceeded(budget.retryAfter)
    } : undefined
    return runAuthorized(execution, async base => {
      authorize(base.actor)
      const parent = services.execution.current()!
      const scope = { ...parent, operation: operation.name, view: app, ...(base.locale && { locale: base.locale }) }
      return services.execution.run(scope, async () => {
        const live = () => services.execution.current() === scope && executionView(application) === app && !!parent.isActive?.()
        const ctx = Object.freeze({ ...makeContext(parent.transaction!, parent.context, base.actor, base.locale, live, owner, operation.name), app })
        if (owner && parent.operationDatabase && (operation.kind === 'query' || parent.tagTransaction)) {
          bindOwnerExecution(ctx, { owner, operation: operation.name, database: parent.operationDatabase,
            models: services.schema.models, options: services.modules.get(owner)?.options, live })
        }
        return executeBusinessOperation(operation, ctx, owner, input, execution.idempotencyKey, services.protection,
          parent.receipts, operation.idempotent ? authentication.sessionId(base.actor) : undefined, () => invokeOperation(operation, { input, app, ctx }))
      })
    }, operation.kind === 'query', admit)
  }

  function runAuthorized<T>(execution: DocumentOptions & { readonly locale?: string }, work: (ctx: AppContext) => Promise<T>, readOnly = false, admit?: (actor: TrustedActor) => Promise<void>): Promise<T> {
    const active = services.execution.current()
    const actorInput = execution.actor ?? active?.actor
    if (!actorInput || (active && !active.actor)) return Promise.reject(new OperationError('RECORD_ACCESS_DENIED', 'An authenticated actor is required.'))
    if (active && execution.actor !== undefined && execution.actor !== active.actor)
      return Promise.reject(new OperationError('RECORD_ACCESS_DENIED', 'Nested operations cannot switch actors.'))
    if (active?.transaction && active.actor) {
      if (admit) return Promise.reject(new OperationError('INVALID_OPERATION', 'Rate limited operations must start outside a transaction.'))
      const ctx = makeContext(active.transaction, active.context, active.actor, execution.locale ?? active.locale, active.isActive ?? (() => false))
      return active.transaction.participate(() => work(ctx))
    }
    const source = active?.context.source === 'studio' ? 'studio' : 'local-api'
    return track(() => inActorScope(actorInput, source, async (actor, context) => {
      if (admit) await admit(actor)
      let contextActive = true
      try {
        const run = readOnly ? services.readDocuments : services.api.transaction
        return await run(async (transaction, database) => {
          const ctx = makeContext(transaction, context, actor, execution.locale, () => contextActive)
          const checkCancellation = () => {
            if (ctx.signal?.aborted) throw new OperationError('CANCELLED', 'Operation cancelled.')
          }
          checkCancellation()
          const result = await services.execution.run({ ...services.execution.current(), actor, context, ...(execution.locale && { locale: execution.locale }), transaction,
            operationDatabase: database,
            ...(!readOnly && { tagTransaction: callback => transaction.participate(() => callback(transaction, database)) }),
            ...(database.receipts && { receipts: database.receipts }), ...(database.outbox && { outbox: database.outbox }), isActive: () => contextActive }, () =>
            transaction.participate(() => work(ctx)))
          // Reject inside the transaction callback so a cancelled write cannot commit.
          checkCancellation()
          return result
        })
      } finally { contextActive = false }
    }))
  }

  function makeContext(transaction: LocalTransactionAPI, operationContext: OperationContext, actor: TrustedActor, locale: string | undefined, isActive: () => boolean, owner?: string, operation?: string): AppContext {
    const { participate, hasRecordAccess: _hasRecordAccess, ...transactionServices } = transaction
    const documents = Object.freeze(Object.fromEntries(Object.entries(transactionServices).map(([name, method]) => [
      name, (input: unknown) => {
        if (inQuery() && !documentReads.has(name)) return Promise.reject(queryViolation())
        if (!isActive()) return Promise.reject(new OperationError('INVALID_OPERATION', 'This execution context is no longer active.'))
        return participate(async () => {
          if (!input || typeof input !== 'object' || Array.isArray(input)) throw new OperationError('INVALID_OPERATION', 'A document service input must be an object.')
          const bound = { ...input, ...(locale ? { locale: (input as { locale?: string }).locale ?? locale } : {}), context: operationContext }
          if (owner && operation && (name === 'create' || name === 'update') && 'data' in bound && bound.data && typeof bound.data === 'object')
            bindControlledWrite(bound, operation, Object.keys(bound.data), isActive, actor.type === 'user' && !actor.superAdmin)
          const project = authorizeApplicationDocument(name as keyof typeof transactionServices, bound, actor, services.schema.models, owner ? operation : undefined)
          const result = await Reflect.apply(method, transaction, [bound])
          return project ? project(result) : result
        })
      },
    ]))) as AppContext['documents']
    let ctx!: AppContext
    const user = profile(actor)
    const signal = services.execution.current()?.signal
    ctx = Object.freeze({
      app: application,
      ...(signal && { signal }),
      ...(operationContext.correlationId ? { correlationId: operationContext.correlationId } : {}),
      ...(user ? { user } : {}), actor,
      ...(locale ? { locale } : {}),
      documents,
      history: Object.freeze({
        async append({ resource, action }: Parameters<AppContext['history']['append']>[0]) {
          if (inQuery()) throw queryViolation()
          if (!owner || !operation || !isActive() || typeof action !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(action))
            throw new OperationError('INVALID_OPERATION', 'Use a registered operation and a bounded action identifier.')
          const { model, id } = resource
          const record = await documents.findById({ model, id })
          if (!record || !isActive()) throw new OperationError('RECORD_ACCESS_DENIED', 'History requires a visible resource.')
          const label = ('business.' + owner + '.' + operation + '.' + action).replace(/[A-Z]/g, c => '_' + c.toLowerCase())
          await transaction.recordActivity(businessActivity({ action: label, resource: { type: 'document', model, id }, context: operationContext,
            ...(locale && { locale }), ...(record.version !== undefined && { versionAfter: record.version }) }))
        },
      }),
    })
    return ctx
  }

  const close = (): Promise<void> => closing ??= (async () => {
    lifecycle = 'closing'
    deactivate(application)
    jobShutdown.abort(new Error('The application is shutting down.'))
    moduleShutdown.abort(new Error('The application is shutting down.'))
    const failures: unknown[] = []
    try { await resources.stopDelivery() } catch (error) { failures.push(error) }
    while (executions.size) await Promise.allSettled([...executions])
    lifecycle = 'closed'
    eventHandlers.clear()
    durable.clear()
    try { await modules.close() } catch (error) { failures.push(error) }
    try { await resources.close() } catch (error) { failures.push(error) }
    if (failures.length) throw new AggregateError(failures, 'Application resources failed to close.')
  })()
  const ready = async () => lifecycle === 'active' && await resources.ready() && lifecycle === 'active'
  const processJobs: App['processJobs'] = (input?) => track(() => services.jobs.processBatch({
    ...input, signal: input?.signal ? AbortSignal.any([jobShutdown.signal, input.signal]) : jobShutdown.signal,
  }))
  const queue: JobsAPI = Object.freeze({
    enqueue: (...args: Parameters<JobsAPI['enqueue']>) => track(() => services.jobs.enqueue(...args)),
    batch: (...args: Parameters<JobsAPI['batch']>) => track(() => services.jobs.batch(...args)),
    chain: (...args: Parameters<JobsAPI['chain']>) => track(() => services.jobs.chain(...args)),
    getBatch: (...args: Parameters<JobsAPI['getBatch']>) => track(() => services.jobs.getBatch(...args)),
    getChain: (...args: Parameters<JobsAPI['getChain']>) => track(() => services.jobs.getChain(...args)),
    schedule: (...args: Parameters<JobsAPI['schedule']>) => track(() => services.jobs.schedule(...args)),
    get: (...args: Parameters<JobsAPI['get']>) => track(() => services.jobs.get(...args)),
    list: (...args: Parameters<JobsAPI['list']>) => track(() => services.jobs.list(...args)),
    cancel: (...args: Parameters<JobsAPI['cancel']>) => track(() => services.jobs.cancel(...args)),
    retry: (...args: Parameters<JobsAPI['retry']>) => track(() => services.jobs.retry(...args)),
    createSchedule: (...args: Parameters<JobsAPI['createSchedule']>) => track(() => services.jobs.createSchedule(...args)),
    setScheduleActive: (...args: Parameters<JobsAPI['setScheduleActive']>) => track(() => services.jobs.setScheduleActive(...args)),
    updateSchedule: (...args: Parameters<JobsAPI['updateSchedule']>) => track(() => services.jobs.updateSchedule(...args)),
    cancelSchedule: (...args: Parameters<JobsAPI['cancelSchedule']>) => track(() => services.jobs.cancelSchedule(...args)),
    listSchedules: (...args: Parameters<JobsAPI['listSchedules']>) => track(() => services.jobs.listSchedules(...args)),
    processBatch: processJobs,
    drain: (...args: Parameters<JobsAPI['drain']>) => track(() => services.jobs.drain(...args)),
  })
  const processOutbox: App['processOutbox'] = (input?) => track(() => {
      const outbox = services.database?.outbox
      if (!outbox) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'The Transactional Outbox is not configured for this application.')
      return services.execution.run({ context: { source: 'system', actor: { type: 'system' } } }, () => outbox.process({
        ...input, activeHandlers: [...durable.keys()], signal: input?.signal ? AbortSignal.any([jobShutdown.signal, input.signal]) : jobShutdown.signal,
      }))
  })
  const declarations = new Set(services.modules.ordered.flatMap(module => module.events ?? []))
  function requireEvent(event: AppEvent<unknown>) {
    if (!declarations.has(event)) throw new OperationError('INVALID_CONFIG', 'Register the event contract in exactly one module.')
  }
  const eventHandlers = new Map<string, Set<(context: AppEventContext<unknown>) => void | Promise<void>>>()
  function mediaCall<T>(options: DocumentOptions | undefined, operation: string, ids: readonly (string | undefined)[],
    work: (context: OperationContext) => Promise<T>): Promise<T> {
    return track(async () => {
      const scope = services.execution.current()
      const actor = options?.actor ?? scope?.actor
      if (!actor || (scope && (scope.actor !== actor || scope.isActive?.() === false)))
        throw new OperationError('RECORD_ACCESS_DENIED', 'A current authenticated Media actor is required.')
      return inActorScope(actor, 'local-api', async (current, context) => {
        if (current.type !== 'user') throw new OperationError('RECORD_ACCESS_DENIED', 'Media requires a signed-in user.')
        if (!current.superAdmin) {
          if (operation === 'maintenance' || !ids.length || ids.some(id => !id))
            throw new OperationError('RECORD_ACCESS_DENIED', 'A role-authorized Media operation requires explicit upload models.')
          const models = services.schema.models
          const targets = ids as readonly string[]
          // A catalog decision already covers the entire requested model set.
          for (const id of operation === 'listMedia' ? targets.slice(0, 1) : new Set(targets)) {
            for (const grant of operation === 'downloadMediaHistory' ? ['downloadMediaFile', 'updateMediaMetadata'] : [operation]) {
              const decision = authorizeMediaAccess(models, current, grant, id, targets)
              if (!decision.allowed) throw new OperationError('RECORD_ACCESS_DENIED', decision.reason)
            }
          }
        }
        return work(context)
      })
    })
  }
  const tracked = <Args extends unknown[], Result>(method: (...args: Args) => Promise<Result>) =>
    (...args: Args) => track(() => method(...args))
  const notifications = testHooks?.notify?.(services.notifications) ?? services.notifications
  const { project, translation } = services
  function applicationSearch(input: GroupSearchInput, options?: DocumentOptions): Promise<GroupSearchResult>
  function applicationSearch(input: ApplicationSearchInput, options?: DocumentOptions): Promise<ApplicationSearchResult>
  function applicationSearch(input: ApplicationSearchInput | GroupSearchInput, options: DocumentOptions = {}): Promise<ApplicationSearchResult | GroupSearchResult> {
    const active = services.execution.current()
    if (active?.transaction || active && options.actor !== undefined && options.actor !== active.actor)
      throw new OperationError('RECORD_ACCESS_DENIED', 'Search cannot change actors or leave an active transaction.')
    if (input.highlight !== undefined && typeof input.highlight !== 'boolean')
      throw new OperationError('QUERY_VALIDATION_ERROR', 'highlight must be a boolean.')
    if ('groupBy' in input) return runAuthorized(options, async ctx => {
      if (input.groupBy !== 'model' || !input.model || typeof input.model !== 'object' || Array.isArray(input.model) || 'models' in input)
        throw new OperationError('QUERY_VALIDATION_ERROR', 'Select a model map for grouped search.')
      const groups = Object.entries(input.model)
      if (!groups.length || groups.length > 10) throw new OperationError('QUERY_VALIDATION_ERROR', 'Select one to ten search groups.')
      const results: Record<string, readonly import('../../../modules/content/types.js').LocalDocument[]> = Object.create(null)
      const pagination: Record<string, import('../../../modules/content/types.js').FindResult['pagination']> = Object.create(null)
      const highlights: Record<string, import('@aonida/sdk/contracts').SearchHighlights[]> = Object.create(null)
      let budget = 200
      for (const [model, group] of groups) {
        input.signal?.throwIfAborted()
        const definition = services.schema.models.find(item => item.id === model)
        if (!definition || !group || typeof group !== 'object' || Array.isArray(group) ||
            Object.keys(group).some(key => !['pagination', 'where', 'select', 'sort'].includes(key)))
          throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid model search options.')
        if (!definition.adminSearch || (input.stage === 'published' && !definition.publishing)) continue
        const request = group.pagination ?? input.pagination
        const normalized = normalizePagination(request, services.config.pagination)
        budget -= normalized.mode === 'off' ? 0 : normalized.limit
        if (budget < 0) throw new OperationError('QUERY_VALIDATION_ERROR', 'Grouped search exceeds the aggregate result budget.')
        const query = { model, search: input.query, stage: input.stage ?? 'draft',
          ...(definition.localization !== 'none' && input.locale ? { locale: input.locale } : {}),
          ...(group.where !== undefined ? { where: group.where } : {}), ...(group.sort !== undefined ? { sort: group.sort } : {}),
          ...(request !== undefined ? { pagination: request } : {}) }
        try { authorizeApplicationDocument('find', query, ctx.actor, services.schema.models) }
        catch (error) {
          if (isOperationError(error) && error.code === 'RECORD_ACCESS_DENIED') continue
          throw error
        }
        const page = selectDocuments(await ctx.documents.find(query), group.select, definition)
        if (normalized.mode === 'off') budget -= page.results.length
        if (budget < 0) throw new OperationError('QUERY_VALIDATION_ERROR', 'Grouped search exceeds the aggregate result budget.')
        if (input.highlight) highlights[model] = page.results.map(data => searchHighlights(data, input.query, definition.adminSearch!.fields))
        results[model] = page.results
        pagination[model] = page.pagination
      }
      return { results, pagination, ...(input.highlight ? { meta: { highlights } } : {}) }
    }, true)
    return track(() => inActorScope(options.actor ?? active?.actor, 'local-api', async () => {
      const { results, pagination } = await services.authorizedSearch(input)
      return { pagination, results: results.map(({ tier, relevance, model, ...data }) => ({ model, data,
        ...(input.highlight ? { meta: { highlights: searchHighlights(data, input.query, [{ path: 'title' }]) } } : {}) })) }
    }))
  }
  function resolveRead<T extends { model: string }>(input: T) {
    const model = services.schema.models.find(candidate => candidate.id === input.model)
    return presentationQuery(input, services.database?.contentReleases, model?.localization !== 'none', !!model?.publishing)
  }
  const publicApp: App = guardEffects({
    rateLimit: rateLimiter(services.database, config.encryption?.namespace, 'application'),
    cache: services.cache,
    withRequest: (request, work) => track(async () => {
      const active = services.execution.current()
      if (active) {
        if (active.request !== request || !active.actor || active.transaction)
          throw new OperationError('RECORD_ACCESS_DENIED', 'Cannot replace an active execution with another request.')
        return work()
      }
      // The authentication layer caches by Request identity. Start fresh even
      // when a host reuses a Request after a previous callback has completed.
      const result = await publicApp.auth.authenticate(new Request(request.url, { headers: request.headers }))
      if (result.status !== 'ok') throw new OperationError(
        result.status === 'rate-limited' ? 'RATE_LIMITED' : result.status === 'unavailable' ? 'DATABASE_CONNECTION_ERROR' : 'RECORD_ACCESS_DENIED',
        'This request requires current authentication.')
      const actor = result.actor
      const context = actorContext(actor, 'local-api')
      return services.execution.run({ request, signal: request.signal, actor, context }, work)
    }),
    tags: tagFacade((command, options = {}) => {
      const active = services.execution.current()
      if (active && (!active.actor || options.actor !== undefined && options.actor !== active.actor))
        return Promise.reject(new OperationError('RECORD_ACCESS_DENIED', 'Nested tag calls cannot change actors.'))
      const source = active?.context.source === 'studio' ? 'studio' : 'local-api'
      if (active?.transaction) {
        if (!active.tagTransaction || !active.actor || !active.isActive?.() || active.workflow ||
            !['assign', 'remove', 'replace', 'assigned'].includes(command.action))
          return Promise.reject(new OperationError('INVALID_OPERATION', 'Only resource assignments may join a writable document transaction.'))
        return services.tags(command, active.actor, source, active.tagTransaction)
      }
      return track(() => inActorScope(options.actor ?? active?.actor, source, actor => services.tags(command, actor, source)))
    }),
    modules: modules.resolver,
    api: Object.freeze<AppAPI>({
      execute,
      search: applicationSearch,
      paginate: <const P extends PaginationInput | undefined = undefined>(
        input: Omit<DocumentInput<'find'>, 'pagination'> & { readonly select?: Readonly<Record<string, true>>; readonly pagination?: P },
        options: DocumentOptions & PaginationIterationOptions = {},
      ) => iteratePages<import('../../../modules/content/types.js').LocalDocument, P>(
        pagination => publicApp.api.find({ ...input, pagination }, options), input.pagination as P, options),
      get: (input, options = {}) => runAuthorized(options, async ctx =>
        sourceDocument(await ctx.documents.get(await resolveRead(input)), services.schema.models.find(model => model.id === input.model), input.presentation), true),
      getSingletonIdentity: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.getSingletonIdentity(input), true),
      getTranslationCounts: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.getTranslationCounts(input), true),
      getLocalization: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.getLocalization(input), true),
      getTranslations: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.getTranslations(input), true),
      getLifecycleMetadata: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.getLifecycleMetadata(input), true),
      findRevisions: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.findRevisions(input), true),
      findRevision: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.findRevision(input), true),
      update: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.update(input)),
      delete: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.delete(input)),
      createLocale: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.createLocale(input)),
      publish: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.publish(input)),
      publishAll: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.publishAll(input)),
      unpublish: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.unpublish(input)),
      discardDraft: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.discardDraft(input)),
      deleteLocale: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.deleteLocale(input)),
      restoreTrash: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.restoreTrash(input)),
      previewRevisionRestore: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.previewRevisionRestore(input), true),
      restoreRevision: (input, options = {}) => runAuthorized(options, ctx => ctx.documents.restoreRevision(input)),
      count: (input, options = {}) => runAuthorized(options, async ctx => ctx.documents.count(await resolveRead(input)), true),
      aggregate: (input, options = {}) => runAuthorized(options, async ctx =>
        input.aggregate === 'count' ? ctx.documents.aggregate(await resolveRead(input))
          : ctx.documents.aggregate(await resolveRead(input)), true),
      findById: (input, options = {}) => runAuthorized(options, async ctx =>
        sourceDocument(await ctx.documents.findById(await resolveRead(input)), services.schema.models.find(model => model.id === input.model), input.presentation), true),
      findOne: (input, options = {}) => runAuthorized(options, async ctx =>
        sourceDocument(await ctx.documents.findOne(await resolveRead(input)), services.schema.models.find(model => model.id === input.model), input.presentation), true),
      find: ({ select, ...input }, options = {}) => runAuthorized(options, async ctx => {
        const model = services.schema.models.find(candidate => candidate.id === input.model)
        const page = await ctx.documents.find(await resolveRead(input))
        if (!model?.presentation) return selectDocuments(page, select, model)
        const results = await Promise.all(page.results.map(async doc => (await sourceDocument(doc, model, input.presentation))!))
        return selectDocuments({ ...page, results }, select, model)
      }, true),
      create: (input, options = {}) => runAuthorized(options, ctx => {
        if (Object.hasOwn(input, 'id')) throw new OperationError('INVALID_DOCUMENT_ID', 'Document IDs are assigned by the model.')
        return ctx.documents.create(input)
      }),
    }),
    auth: Object.freeze({
      get actor() {
        const scope = services.execution.current()
        return scope?.actor ?? scope?.worker ?? (scope?.context.actor?.type === 'system' ? systemIdentity : undefined)
      },
      get user() { return profile(services.execution.current()?.actor) },
      authenticate: (request: Request, provider?: string) => track(async () => {
      if (provider !== undefined) return authentication.external(request, provider)
      const result = await authentication.actor(request)
      return result.status === 'forbidden' && !request.headers.has('x-api-key') ? authentication.roleActor(request) : result
    }), status: () => track(() => authentication.status()) }),
    notifications: Object.freeze({
      ...notifications, delivery: tracked(notifications.delivery), confirm: tracked(notifications.confirm), send: tracked(notifications.send), prune: tracked(notifications.prune),
    }),
    email: Object.freeze({ ...services.email, send: tracked(services.email.send) }),
    media: Object.freeze<Media>({
      upload: ({ file, model, destination, data = {} }, options) => {
        const uploads = services.schema.models.filter(candidate => candidate.upload)
        const target = model === undefined && uploads.length === 1 ? uploads[0] : uploads.find(item => item.id === model)
        return mediaCall(options, 'uploadMediaFile', [target?.id], context => {
          if (!target) throw new OperationError('INVALID_MODEL', 'Select one registered upload model.')
          return services.media.upload({ model: target.id, ...(destination !== undefined && { destination }), data, context, filename: file.name, contentType: file.type, get body() { return file.stream() } })
        })
      },
      list: async (input = {}, options) => {
        const models = searchModels(input, 100)
        if (models === null) throw new OperationError('INVALID_OPERATION', 'Invalid media collections.', { errorReason: 'mediaCollectionUnavailable' })
        const query = { ...input, ...(models ? { model: models } : {}) }
        return mediaCall(options, 'listMedia', models ?? [], context => services.media.list({ ...query, context }))
      },
      listVisual: (input, options) => mediaCall(options, 'listMedia', [input.model], context => services.media.listVisual({ ...input, context })),
      signRead: (input, options) => mediaCall(options, 'downloadMediaFile', [input.model], context => services.media.signRead({ ...input, context })),
      setArchived: (input, options) => mediaCall(options, 'updateMediaMetadata', [input.model], context => services.media.setArchived({ ...input, context })),
      replace: (input, options) => mediaCall(options, 'updateMediaMetadata', [input.model], context => services.media.replace({ ...input, context })),
      get: (input, options) => {
        const request = { ...input }
        const operation = request.sourceVersion === undefined ? 'downloadMediaFile' : 'downloadMediaHistory'
        return mediaCall(options, operation, [request.model], context => services.media.get({ ...request, context }))
      },
      stat: (input, options) => mediaCall(options, 'getMediaMetadata', [input.model], context => services.media.stat({ ...input, context })),
      inspect: (input, options) => mediaCall(options, 'getMediaMetadata', [input.model], context => services.media.inspect({ ...input, context })),
      usage: (input, options) => mediaCall(options, 'getMediaUsage', [input.model], context => services.media.usage({ ...input, context })),
      previewRetirement: (input, options) => mediaCall(options, 'previewMediaRetirement', [input.model], context => services.media.previewRetirement({ ...input, context })),
      revalidateRetirement: (input, options) => mediaCall(options, 'revalidateMediaRetirement', [input.model], context => services.media.revalidateRetirement({ ...input, context })),
      confirmRetirement: (input, options) => mediaCall(options, 'confirmMediaRetirement', [input.model], context => services.media.confirmRetirement({ ...input, context })),
      renditions: (input, options) => mediaCall(options, 'listMediaRenditions', [input.model], context => services.media.renditions({ ...input, context })),
      createRendition: (input, options) => mediaCall(options, 'createMediaRendition', [input.model], context => services.media.createRendition({ ...input, context })),
      delete: (input, options) => mediaCall(options, 'deleteMedia', [input.model], context => services.media.delete({ ...input, context })),
      deleteMany: (input, options) => mediaCall(options, 'deleteMedia', input.map(item => item.model), context => services.media.deleteMany(input, context)),
      // Native maintenance and transport methods have no record-scoped context.
      reconcile: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.reconcile(input)),
      planStorageMigration: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.planStorageMigration(input)),
      migrateStorage: (input, options) => mediaCall(options, 'maintenance', [input.model], () => services.media.migrateStorage(input)),
      createServerRendition: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.createServerRendition(input)),
      createUploadTransfer: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.createUploadTransfer(input)),
      claimUploadTransfer: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.claimUploadTransfer(input)),
      resumeUploadTransfer: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.resumeUploadTransfer(input)),
      uploadTransferPart: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.uploadTransferPart(input)),
      completeUploadTransfer: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.completeUploadTransfer(input)),
      cancelUploadTransfer: (input, options) => mediaCall(options, 'maintenance', [], () => services.media.cancelUploadTransfer(input)),
    }),
    ...(services.importExport ? { importExport: bindImportExport(services, track) } : {}),
    storage: createStorageAPI(services.config.providers?.storage ?? {}, track),
    locale: Object.freeze({
      get: tracked(project.get),
      initialize: tracked(project.initialize),
      registerLocale: tracked(project.registerLocale),
      updateLocale: tracked(project.updateLocale),
      setDefaultLocale: tracked(project.setDefaultLocale),
      setDefaultSchedulingTimeZone: tracked(project.setDefaultSchedulingTimeZone),
      deleteLocale: tracked(project.deleteLocale),
      getModelLocalePolicy: tracked(project.getModelLocalePolicy),
      listModelLocalePolicies: tracked(project.listModelLocalePolicies),
      setModelLocalePolicy: tracked(project.setModelLocalePolicy),
      resetModelLocalePolicy: tracked(project.resetModelLocalePolicy),
      exportConfiguration: tracked(project.exportConfiguration),
      planConfiguration: tracked(project.planConfiguration),
      applyConfiguration: tracked(project.applyConfiguration),
      status: translation.status,
      eligibleFields: translation.eligibleFields,
      translateField: tracked(translation.translateField),
      translateDocument: tracked(translation.translateDocument),
      translateMissing: tracked(translation.translateMissing),
    }),
    events: Object.freeze({
      async emit<Input>(event: AppEvent<Input>, raw: unknown): Promise<void> {
        await track(async () => {
          requireEvent(event)
          const parsed = event.schema.safeParse(raw)
          if (!parsed.success) throw new ValidationError('Invalid event payload.', {
            cause: parsed.error, validationIssues: validationIssuesFrom(parsed.error), operation: event.name, outcome: 'not_started',
          })
          const payload = parsed.data
          if (event.durable) {
            const active = services.execution.current()
            const handlers = [...durable].filter(([, listener]) => listener.name === event.name).map(([id]) => id)
            if (!handlers.length) throw new OperationError('INVALID_CONFIG', 'No durable event handlers registered.')
            const json = JSON.stringify(payload)
            if (!json || Buffer.byteLength(json) > 262144 || !isDeepStrictEqual(payload, JSON.parse(json)) ||
                !isDeepStrictEqual(payload, event.schema.parse(JSON.parse(json))))
              throw new OperationError('INVALID_OPERATION', 'Durable events require a stable JSON payload of at most 256 KiB.')
            const delivery = { id: crypto.randomUUID(), time: new Date().toISOString(), name: event.name, payload: JSON.parse(json) }
            const append = (outbox?: import('../../../modules/content/public/outbox.js').TransactionalOutbox) => {
              if (!outbox?.appendCustom) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Configure the Transactional Outbox for durable events.')
              return outbox.appendCustom(delivery, handlers)
            }
            if (active?.transaction) {
              if (!active.isActive?.()) throw new OperationError('INVALID_OPERATION', 'The event transaction is no longer active.')
              await active.transaction.participate(() => append(active.outbox))
            } else await services.api.transaction((_tx, database) => append(database.outbox))
            return
          }
          if (services.execution.current()?.transaction) {
            throw new OperationError('INVALID_OPERATION', 'In-process events cannot be emitted inside a database transaction. Use a durable Outbox event or emit after the operation commits.')
          }
          testHooks?.event?.(event, payload)
          const handlers = eventHandlers.get(event.name)
          const scope = services.execution.current()
          if (handlers) for (const handler of handlers) await handler({ payload, app: application, ...(scope?.context.correlationId ? { correlationId: scope.context.correlationId } : {}), ...(scope?.actor ? { actor: scope.actor } : {}) })
        })
      },
      on<Input>(event: AppEvent<Input>, handler: (context: AppEventContext<Input>) => void | Promise<void>, options?: { readonly id: string }) {
        if (lifecycle !== 'active') throw new OperationError('INVALID_OPERATION', 'The application is closing or closed.')
        requireEvent(event)
        if (event.durable) {
          const id = options?.id
          if (!services.database?.outbox || !id || !/^[a-z][a-zA-Z0-9._-]{0,78}$/.test(id) || durable.has(id))
            throw new OperationError('INVALID_CONFIG', 'Durable events require a configured Outbox and unique stable handler ID.')
          const listener = { name: event.name, async run(delivery: import('../../../modules/content/public/outbox.js').CustomDelivery, signal: AbortSignal) {
            await handler({ payload: event.schema.parse(delivery.payload), app: application, eventId: delivery.id, signal })
          } }
          durable.set(id, listener)
          return () => { if (durable.get(id) === listener) durable.delete(id) }
        }
        let handlers = eventHandlers.get(event.name)
        if (!handlers) eventHandlers.set(event.name, handlers = new Set())
        const listener = handler as (context: AppEventContext<unknown>) => void | Promise<void>
        handlers.add(listener)
        return () => { handlers?.delete(listener); if (handlers?.size === 0) eventHandlers.delete(event.name) }
      },
    }),
    workflows: services.workflowRuntime.api(actor => authentication.currentActor(actor),track),
    jobs: testHooks?.queue ?? queue,
    ready,
    close: () => inQuery() ? Promise.reject(queryViolation()) : close(),
    processJobs: (...args) => inQuery() ? Promise.reject(queryViolation()) : processJobs(...args),
    processOutbox: (...args) => inQuery() ? Promise.reject(queryViolation()) : processOutbox(...args),
    logger: services.logger,
  })
  application = publicApp
  try {
    services.workflowRuntime.subscribe(publicApp)
    await modules.initialize(services.modules.ordered, publicApp, moduleShutdown.signal, pending => {
      executions.add(pending)
      void pending.finally(() => executions.delete(pending)).catch(() => undefined)
    })
    resources.startDelivery()
  } catch (error) {
    try { await publicApp.close() }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Application startup failed and resource cleanup also reported an error.') }
    throw error
  }
  return { app: publicApp, services, authentication, origin: resources.origin, ready, close, dispatch: track, runRequest }
}

function bindImportExport(services: AppServices, track: <T>(work: () => T | Promise<T>) => Promise<T>): AppImportExport {
  const capability = services.importExport!
  const trustedScope = () => {
    const scope = services.execution.current()
    if (!scope?.actor) throw new OperationError('TRANSFER_ACCESS_DENIED', 'Import/export requires a trusted authenticated execution actor.')
    return scope
  }
  const authorize = (scope: NonNullable<ReturnType<typeof trustedScope>>, model: string, locale: string | undefined,
    stage: 'draft' | 'published', mode: 'import' | 'export') => importExportAuthorization(
    { schema: services.schema, permissions: services.permissions, api: services.api }, scope.context, scope.actor!, model, locale, stage, mode)
  const authorizeInput = (model: string, locale: string | undefined, stage: 'draft' | 'published', mode: 'import' | 'export') => {
    const scope = trustedScope()
    return { scope, authorization: authorize(scope, model, locale, stage, mode) }
  }
  return Object.freeze({
    inspect: (input: Parameters<ImportExportAPI['inspect']>[0]) => track(() => capability.inspect(input)),
    validate: (input: Omit<Parameters<ImportExportAPI['validate']>[0], 'authorization'>) => track(() => capability.validate({
      ...input, authorization: authorizeInput(input.model, input.locale, 'draft', 'import').authorization,
    })),
    importFile: (input: Omit<Parameters<ImportExportAPI['importFile']>[0], 'authorization' | 'context'>) => track(() => {
      const { scope, authorization } = authorizeInput(input.model, input.locale, 'draft', 'import')
      return capability.importFile({ ...input, context: scope.context, authorization })
    }),
    exportFile: (input: Omit<Parameters<ImportExportAPI['exportFile']>[0], 'authorization'>) => track(() => capability.exportFile({
      ...input, authorization: authorizeInput(input.model, input.locale, input.stage ?? 'draft', 'export').authorization,
    })),
  })
}

function createStorageAPI(providers: StorageInstances, track: <T>(work: () => T | Promise<T>) => Promise<T>, selected = 'default'): StorageAPI {
  const resolve = (): StorageAdapter => {
    const adapter = selected === 'default'
      ? providers.default
      : providers[selected]
    if (!adapter) throw new OperationError('INVALID_CONFIG', `Storage provider "${selected}" is not configured.`)
    if (!adapter.raw || adapter.raw === adapter) throw new OperationError('UNSUPPORTED_STORAGE_CAPABILITY', `Storage provider "${selected}" has no isolated raw namespace.`)
    return adapter.raw
  }
  const api: StorageAPI = {
    put(key, data, options = {}) {
      if (inQuery()) return Promise.reject(queryViolation())
      return track(async () => {
        const adapter = resolve()
        const bytes = data instanceof Uint8Array ? data : undefined
        const body: ReadableStream<Uint8Array> = bytes ? new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } }) : data as ReadableStream<Uint8Array>
        const maxBytes = bytes?.byteLength ?? 90_000_000
        return adapter.put({ key, body, contentType: options.contentType ?? 'application/octet-stream', filename: options.filename ?? key.split('/').pop() ?? 'object', maxBytes })
      })
    },
    get(key, options = {}) {
      return track(() => resolve().get({ ...options, key }))
    },
    exists(key) { return track(async () => (await resolve().stat(key)) !== null) },
    stat(key) { return track(() => resolve().stat(key)) },
    delete(key) { if (inQuery()) return Promise.reject(queryViolation()); return track(() => resolve().delete(key)) },
    async *list({ limit = 100, after } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || (after !== undefined && typeof after !== 'string'))
        throw new OperationError('INVALID_OPERATION', 'Storage listing requires a limit of 1–1000 and an optional previous key.')
      const adapter = await track(resolve)
      if (!adapter.listKeys) throw new OperationError('UNSUPPORTED_STORAGE_CAPABILITY', `Storage provider "${selected}" does not support listing.`)
      const iterator = adapter.listKeys()[Symbol.asyncIterator]()
      try {
        let started = after === undefined
        let remaining = limit
        while (remaining > 0) {
          const next = await track(() => iterator.next())
          if (next.done) return
          if (!started) { started = next.value === after; continue }
          remaining--
          yield next.value
        }
      } finally { await iterator.return?.() }
    },
    use(name) {
      if (name !== 'default' && !Object.hasOwn(providers, name)) throw new OperationError('INVALID_CONFIG', `Storage provider "${name}" is not configured.`)
      return createStorageAPI(providers, track, name)
    },
  }
  return Object.freeze(api)
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function operationAccessContext(input: unknown, locale?: string) {
  return {
    ...(isRecord(input) && typeof input.model === 'string' ? { model: input.model } : {}),
    ...(isRecord(input) && typeof input.locale === 'string' ? { locale: input.locale } : locale ? { locale } : {}),
    ...(isRecord(input) && typeof input.stage === 'string' ? { stage: input.stage } : {}),
  }
}
