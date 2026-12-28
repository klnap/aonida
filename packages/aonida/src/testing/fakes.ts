import type { JobsAPI, JobExecution } from '../../../modules/jobs/jobs.js'
import type { Pagination, PaginationResult, Paginated } from '@aonida/sdk/contracts'
import type { NotificationAPI } from '../../../modules/notifications/registry.js'
import type { EmailAdapter, EmailMessage, EmailAdapterResult } from '../providers/email/index.js'
import type { StorageAdapter, StorageGetInput, StorageObjectMetadata, StoragePutInput } from '../providers/storage/types.js'
import type { TranslationProvider, TranslationRequest, TranslationResult } from '../../../modules/localization/translation.js'

export interface Calls<T> {
  readonly all: readonly T[]
  clear(): void
}

function calls<T>() {
  const entries: T[] = []
  return {
    capture: (entry: T) => { entries.push(entry) },
    view: (): Calls<T> => Object.freeze({ get all() { return entries.slice() }, clear: () => { entries.length = 0 } }),
  }
}

export interface FakeEmail {
  readonly calls: Calls<FakeEmailCall>
  readonly adapter: EmailAdapter
  readonly accepted: EmailAdapterResult
  /** Fail the next send after recording its sanitized call. */
  failNext(error?: Error): void
}

export interface FakeEmailCall {
  readonly method: 'send'
  readonly recipients: number
  readonly hasHtml: boolean
  readonly hasText: boolean
}

export function fakeEmail(): FakeEmail {
  const captured = calls<FakeEmailCall>()
  const accepted = Object.freeze({ accepted: true })
  let failure: Error | undefined
  const adapter: EmailAdapter = Object.freeze({
    name: 'test-email', delivers: true, defaultFrom: 'test@localhost.test',
    async send(message: EmailMessage) {
      captured.capture({
        method: 'send',
        recipients: Array.isArray(message.to) ? message.to.length : 1,
        hasHtml: message.html !== undefined,
        hasText: message.text !== undefined,
      })
      const current = failure
      failure = undefined
      if (current) throw current
      return accepted
    },
  })
  return Object.freeze({
    calls: captured.view(), adapter, accepted,
    failNext(error = new Error('Configured fake email failure.')) { failure = error },
  })
}

export interface FakeStorage {
  readonly calls: Calls<FakeStorageCall>
  readonly adapter: StorageAdapter
}

export type FakeStorageCall =
  | { readonly method: 'put'; readonly key: string; readonly contentType: string; readonly filename: string; readonly maxBytes: number; readonly width?: number; readonly height?: number }
  | { readonly method: 'get'; readonly key: string; readonly start?: number; readonly end?: number }
  | { readonly method: 'stat' | 'delete'; readonly key: string }

export function fakeStorage(id = 'local'): FakeStorage {
  return storageNamespace(id, false)
}
function storageNamespace(id: string, raw: boolean, captured = calls<FakeStorageCall>()): FakeStorage {
  const isolated = raw ? undefined : storageNamespace(id, true, captured).adapter
  const objects = new Map<string, { metadata: StorageObjectMetadata; bytes: Uint8Array }>()
  const adapter: StorageAdapter = Object.freeze({
    ...(isolated && { raw: isolated }),
    id,
    capabilities: Object.freeze({ rangeReads: true, directUpload: false, imageTransformations: false, videoTransformations: false, signedDelivery: false, publiclyReadable: false }),
    async put(input: StoragePutInput) {
      captured.capture({ method: 'put', key: input.key, contentType: input.contentType, filename: input.filename, maxBytes: input.maxBytes, ...(input.width === undefined ? {} : { width: input.width }), ...(input.height === undefined ? {} : { height: input.height }) })
      const chunks: Uint8Array[] = []
      const reader = input.body.getReader()
      try { for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value) } }
      finally { reader.releaseLock() }
      const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
      if (size > input.maxBytes) throw new RangeError('Fake storage upload exceeds maxBytes.')
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      const metadata: StorageObjectMetadata = Object.freeze({ key: input.key, contentType: input.contentType, filename: input.filename, size, createdAt: new Date().toISOString(), ...(input.width === undefined ? {} : { width: input.width }), ...(input.height === undefined ? {} : { height: input.height }) })
      objects.set(input.key, { metadata, bytes })
      return metadata
    },
    async get({ key, start = 0, end }: StorageGetInput) {
      captured.capture({ method: 'get', key, start, ...(end === undefined ? {} : { end }) })
      const item = objects.get(key)
      if (!item) return null
      const last = Math.min(end ?? item.bytes.length, item.bytes.length)
      const bytes = item.bytes.slice(start, last + 1)
      return { ...item.metadata, body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } }), start, end: start + bytes.length - 1 }
    },
    async stat(key: string) { captured.capture({ method: 'stat', key }); return objects.get(key)?.metadata ?? null },
    async delete(key: string) { captured.capture({ method: 'delete', key }); objects.delete(key) },
    async close() { objects.clear(); await isolated?.close?.() },
  })
  return Object.freeze({ calls: captured.view(), adapter })
}

export interface FakeTranslation {
  readonly calls: Calls<TranslationRequest>
  readonly provider: TranslationProvider
  respondWith(responder: (request: TranslationRequest) => TranslationResult | Promise<TranslationResult>): void
}

export function fakeTranslation(): FakeTranslation {
  const captured = calls<TranslationRequest>()
  let responder: ((request: TranslationRequest) => TranslationResult | Promise<TranslationResult>) | undefined
  const provider: TranslationProvider = Object.freeze({
    dataBoundary: 'local',
    async translate(request: TranslationRequest) {
      captured.capture(request)
      if (!responder) throw new Error('Fake translation has no response configured; call fake.translation.respondWith() first.')
      return responder(request)
    },
  })
  return Object.freeze({ calls: captured.view(), provider, respondWith(value: (request: TranslationRequest) => TranslationResult | Promise<TranslationResult>) { responder = value } })
}

export interface FakeDispatch { readonly method: string; readonly name?: string; readonly input?: unknown; readonly options?: unknown }

export interface FakeQueue {
  readonly calls: Calls<FakeDispatch>
  readonly api: JobsAPI
}

export function fakeQueue(): FakeQueue {
  const captured = calls<FakeDispatch>()
  const executions = new Map<string, JobExecution>()
  let nextId = 0
  const dispatch = (method: string, name?: string, input?: unknown, options?: unknown): JobExecution => {
    captured.capture({ method, ...(name ? { name } : {}), ...(input === undefined ? {} : { input }), ...(options === undefined ? {} : { options }) })
    const execution: JobExecution = Object.freeze({ id: `fake-job-${++nextId}`, name: name ?? 'unknown', status: 'queued', scheduledAt: new Date().toISOString(), attempts: 0 })
    executions.set(execution.id, execution)
    return execution
  }
  const unsupported = (method: string): never => {
    captured.capture({ method })
    throw new Error(`fake.queue captures dispatch but does not execute queue workers (${method}).`)
  }
  const api: JobsAPI = Object.freeze({
    enqueue: async (name: string, input: unknown, options?: Parameters<JobsAPI['enqueue']>[2]) => dispatch('enqueue', name, input, options),
    async batch(items: Parameters<JobsAPI['batch']>[0]) { captured.capture({ method: 'batch', input: items }); return { id: 'fake-batch-' + (++nextId), status: 'queued' as const, total: items.length, queued: items.length, running: 0, succeeded: 0, failed: 0, cancelled: 0 } },
    async chain(items: Parameters<JobsAPI['chain']>[0]) { captured.capture({ method: 'chain', input: items }); return { id: 'fake-chain-' + (++nextId), status: 'queued' as const, total: items.length, queued: items.length, running: 0, succeeded: 0, failed: 0, cancelled: 0, completedSteps: 0, currentStep: 0 } },
    async getBatch(id: string) { captured.capture({ method: 'getBatch', input: { id } }); return null },
    async getChain(id: string) { captured.capture({ method: 'getChain', input: { id } }); return null },
    schedule: async (name: string, input: unknown, runAt: Date, options?: Parameters<JobsAPI['schedule']>[3]) => dispatch('schedule', name, input, { ...options, runAt }),
    async get(id: string) { captured.capture({ method: 'get', input: { id } }); return executions.get(id) ?? null },
    async list<const P extends Pagination | undefined = undefined>(options?: { readonly pagination?: P; readonly status?: import('../../../modules/jobs/jobs.js').JobStatus }): Promise<Paginated<JobExecution, P>> {
      captured.capture({ method: 'list', ...(options ? { input: options } : {}) })
      const pagination = options?.pagination === false ? false : { mode: 'page' as const, page: 1, limit: 20,
        range: { from: executions.size ? 1 : 0, to: executions.size }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } }
      return { results: [...executions.values()], pagination: pagination as PaginationResult<P> }
    },
    async cancel(id: string) { captured.capture({ method: 'cancel', input: { id } }); return executions.delete(id) },
    async retry(id: string) { const found = executions.get(id); if (!found) throw new Error('Fake execution "' + id + '" was not captured.'); return dispatch('retry', found.name, {}, { executionId: id }) },
    async createSchedule(input: Parameters<JobsAPI['createSchedule']>[0]) { captured.capture({ method: 'createSchedule', name: input.name, input }); return { id: 'fake-schedule-' + (++nextId), nextRunAt: new Date().toISOString(), active: true as const } },
    async setScheduleActive(id: string, active: boolean) { captured.capture({ method: 'setScheduleActive', input: { id, active } }); return true },
    async updateSchedule(id: string, input: Parameters<JobsAPI['updateSchedule']>[1]) { captured.capture({ method: 'updateSchedule', input: { id, ...input } }); return true },
    async cancelSchedule(id: string) { captured.capture({ method: 'cancelSchedule', input: { id } }); return true },
    async listSchedules() { captured.capture({ method: 'listSchedules' }); return [] },
    async processBatch(_options?: Parameters<JobsAPI['processBatch']>[0]) { return unsupported('processBatch') },
    async drain(_timeoutMs?: number) { return unsupported('drain') },
  })
  return Object.freeze({ calls: captured.view(), api })
}

export interface FakeNotifications {
  readonly calls: Calls<Parameters<NotificationAPI['send']>[0]>
  readonly api: NotificationAPI
  setTypes(types: NotificationAPI['types'], categories: NotificationAPI['categories']): void
}

export function fakeNotifications(): FakeNotifications {
  const captured = calls<Parameters<NotificationAPI['send']>[0]>()
  let types: NotificationAPI['types'] = []
  let categories: NotificationAPI['categories'] = []
  const api: NotificationAPI = Object.freeze({
    get types() { return types },
    get categories() { return categories },
    async send(input: Parameters<NotificationAPI['send']>[0]) {
      if (!types.some(type => type.name === input.type) || !Array.isArray(input.recipients) || input.recipients.length === 0 ||
          input.recipients.some(id => !/^user:[A-Za-z0-9_-]{1,128}$/.test(id)) ||
          typeof input.idempotencyKey !== 'string' || !input.idempotencyKey || input.idempotencyKey.length > 200 ||
          !input.data || Object.getPrototypeOf(input.data) !== Object.prototype) {
        throw new TypeError('Fake notification input does not satisfy the registered notification contract.')
      }
      captured.capture(input)
      return { created: new Set(input.recipients).size, duplicates: 0, skipped: 0 }
    },
    async delivery() { return null },
    async confirm() { return false },
    async prune() { return 0 },
  })
  return Object.freeze({ calls: captured.view(), api, setTypes: (nextTypes: NotificationAPI['types'], nextCategories: NotificationAPI['categories']) => { types = nextTypes; categories = nextCategories } })
}

export interface FakeEvents {
  readonly calls: Calls<{ readonly name: string; readonly payload: unknown }>
  capture(name: string, payload: unknown): void
}

export function fakeEvents(): FakeEvents {
  const captured = calls<{ readonly name: string; readonly payload: unknown }>()
  return Object.freeze({ calls: captured.view(), capture: (name: string, payload: unknown) => captured.capture({ name, payload }) })
}
