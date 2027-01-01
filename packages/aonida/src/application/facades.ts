import { OperationError } from '../errors.js'
import type { App, ConfiguredApp } from './instance.js'
import { resolveApp } from './runtime.js'

/** Optionally augment this interface once in the consuming TypeScript project. */
export interface RegisteredApplication {}
type Runtime = RegisteredApplication extends { config: infer C }
  ? ConfiguredApp<C> & Pick<App, 'auth' | 'tags' | 'media' | 'locale'> & {
      readonly modules: import('../models/types.js').ModuleResolver<ConfiguredApp<C>['services']>
    }
  : App

// A closed list prevents accidental forwarding of worker or private methods.
// The mapped type requires every public method, including overloaded methods.
function methods<T extends object>(resolve: () => object, keys: NoInfer<Record<keyof T, true>>): T {
  const result: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(keys)) {
    result[key] = (...args: unknown[]) => {
      const service = resolve()
      return Reflect.apply(Reflect.get(service, key), service, args)
    }
  }
  return Object.freeze(result) as T
}

export const api: Runtime['api'] = methods(() => resolveApp('api').api, {
  execute: true,
  search: true,
  paginate: true,
  get: true,
  getSingletonIdentity: true,
  getTranslationCounts: true,
  getLocalization: true,
  getTranslations: true,
  getLifecycleMetadata: true,
  findRevisions: true,
  findRevision: true,
  update: true,
  delete: true,
  createLocale: true,
  publish: true,
  publishAll: true,
  unpublish: true,
  discardDraft: true,
  deleteLocale: true,
  restoreTrash: true,
  restoreRevision: true,
  previewRevisionRestore: true,
  count: true,
  aggregate: true,
  findById: true,
  findOne: true,
  find: true,
  create: true,
})
export const auth: Runtime['auth'] = Object.freeze({
  get actor() { return resolveApp('auth').auth.actor },
  get user() { return resolveApp('auth').auth.user },
  ...methods<Omit<App['auth'], 'actor' | 'user'>>(() => resolveApp('auth').auth, {
    authenticate: true,
    status: true,
  }),
})
export const cache: Runtime['cache'] = methods(() => resolveApp('cache').cache, {
  get: true,
  has: true,
  set: true,
  delete: true,
  invalidate: true,
  clear: true,
  remember: true,
})
export const media: Runtime['media'] = methods(() => resolveApp('media').media, {
  upload: true,
  replace: true,
  setArchived: true,
  list: true,
  listVisual: true,
  signRead: true,
  get: true,
  stat: true,
  inspect: true,
  usage: true,
  previewRetirement: true,
  revalidateRetirement: true,
  confirmRetirement: true,
  renditions: true,
  createRendition: true,
  delete: true,
  deleteMany: true,
  reconcile: true,
  planStorageMigration: true,
  migrateStorage: true,
  createServerRendition: true,
  createUploadTransfer: true,
  claimUploadTransfer: true,
  resumeUploadTransfer: true,
  uploadTransferPart: true,
  completeUploadTransfer: true,
  cancelUploadTransfer: true,
})
export const events: Runtime['events'] = methods(() => resolveApp('events').events, {
  emit: true,
  on: true,
})
export const workflows: Runtime['workflows'] = methods(() => resolveApp('workflows').workflows, {
  start: true,
  get: true,
  wait: true,
  cancel: true,
  retry: true,
  reconcile: true,
})
export const rateLimit: Runtime['rateLimit'] = methods(() => resolveApp('rateLimit').rateLimit, {
  consume: true,
})
export const tags: Runtime['tags'] = methods(() => resolveApp('tags').tags, {
  find: true,
  findById: true,
  create: true,
  update: true,
  move: true,
  merge: true,
  delete: true,
  assigned: true,
  assign: true,
  undo: true,
  remove: true,
  replace: true,
})
export const locale: Runtime['locale'] = methods(() => resolveApp('locale').locale, {
  get: true,
  initialize: true,
  registerLocale: true,
  updateLocale: true,
  setDefaultLocale: true,
  setDefaultSchedulingTimeZone: true,
  deleteLocale: true,
  getModelLocalePolicy: true,
  listModelLocalePolicies: true,
  setModelLocalePolicy: true,
  resetModelLocalePolicy: true,
  status: true,
  eligibleFields: true,
  translateField: true,
  translateDocument: true,
  translateMissing: true,
})
export const jobs: Omit<Runtime['jobs'], 'processBatch' | 'drain'> = methods(() => resolveApp('jobs').jobs, {
  enqueue: true,
  batch: true,
  chain: true,
  getBatch: true,
  getChain: true,
  schedule: true,
  get: true,
  list: true,
  cancel: true,
  retry: true,
  createSchedule: true,
  setScheduleActive: true,
  updateSchedule: true,
  cancelSchedule: true,
  listSchedules: true,
})
export const logger: App['logger'] = (entry) => resolveApp('logger').logger(entry)
export const email: App['email'] = Object.freeze({
  get adapterName() {
    return resolveApp('email').email.adapterName
  },
  get deliveryAvailable() {
    return resolveApp('email').email.deliveryAvailable
  },
  send: (message: Parameters<App['email']['send']>[0]) => resolveApp('email').email.send(message),
})
export const notifications: App['notifications'] = Object.freeze({
  get types() {
    return resolveApp('notifications').notifications.types
  },
  get categories() {
    return resolveApp('notifications').notifications.categories
  },
  ...methods<Pick<App['notifications'], 'send' | 'prune' | 'delivery' | 'confirm'>>(
    () => resolveApp('notifications').notifications,
    { send: true, prune: true, delivery: true, confirm: true },
  ),
})

export const importExport: NonNullable<App['importExport']> & { readonly available: boolean } =
  Object.freeze({
    get available() {
      return !!resolveApp('importExport').importExport
    },
    ...methods<NonNullable<App['importExport']>>(
      () => {
        const service = resolveApp('importExport').importExport
        if (!service)
          throw new OperationError(
            'MODULE_NOT_FOUND',
            'Register importExportModule to use importExport.',
          )
        return service
      },
      { inspect: true, validate: true, importFile: true, exportFile: true },
    ),
  })

function store(name?: string): App['storage'] {
  return Object.freeze({
    ...methods<Omit<App['storage'], 'use'>>(
      () => {
        const service = resolveApp('storage').storage
        return name === undefined ? service : service.use(name)
      },
      { put: true, get: true, exists: true, stat: true, delete: true, list: true },
    ),
    use(provider: string) {
      resolveApp('storage').storage.use(provider)
      return store(provider)
    },
  })
}
export const storage: Runtime['storage'] = store()

// A captured peer method must recheck the caller's dependency on every call.
function peer(name: string, value: unknown) {
  return methods<Record<string, unknown>>(
    () => resolveApp('modules').modules.get(name) as object,
    Object.fromEntries(Object.keys(value as object).map((key) => [key, true as const])),
  )
}
export const modules: Runtime['modules'] = Object.freeze({
  has: (name: string) => resolveApp('modules').modules.has(name),
  get: (name: string) => peer(name, resolveApp('modules').modules.get(name)),
  optional(name: string, callback?: (api: unknown) => unknown) {
    const value = resolveApp('modules').modules.optional(name)
    if (!value) return
    const api = peer(name, value)
    return callback ? callback(api) : api
  },
}) as Runtime['modules']
