import { AsyncLocalStorage } from 'node:async_hooks'
import { OperationError } from '../errors.js'
import type { App } from './instance.js'

// Keep the restriction even for detached callbacks and captured service methods.
const queries = new AsyncLocalStorage<true>()
export const inQuery = () => queries.getStore() === true
export const runQuery = <T>(work: () => T) => queries.run(true, work)
export const queryViolation = () => new OperationError('INVALID_OPERATION', 'A read-only query cannot execute managed writes or mutations.')

export const documentReads = new Set([
  'find', 'findOne', 'count', 'aggregate', 'findById', 'get', 'getSingletonIdentity', 'getTranslationCounts',
  'getLocalization', 'getTranslations', 'getLifecycleMetadata', 'findRevisions', 'findRevision', 'previewRevisionRestore',
])

// Restrict effects even through an explicitly held application. Only wrap methods
// once, never enumerate request-dependent properties or inspect method names for kind.
export function guardEffects(app: App): App {
  const reads = {
    jobs: ['list', 'get', 'listSchedules'],
    email: [], notifications: ['list', 'unreadCount'],
    events: [], workflows: ['get', 'wait'],
    tags: ['find', 'assigned'], importExport: ['inspect'],
    media: ['list', 'listVisual', 'get', 'stat', 'inspect', 'usage', 'renditions'],
    locale: ['get', 'getModelLocalePolicy', 'listModelLocalePolicies', 'exportConfiguration', 'status', 'eligibleFields'],
  } satisfies Partial<Record<keyof App, string[]>>
  const guarded = { ...app }
  for (const [field, allowed] of Object.entries<string[]>(reads)) {
    const service = app[field as keyof typeof reads]
    if (!service) continue
    const descriptors = Object.getOwnPropertyDescriptors(service)
    for (const [name, descriptor] of Object.entries(descriptors)) {
      const method = descriptor.value
      if (typeof method !== 'function' || allowed.includes(name)) continue
      descriptor.value = (...args: unknown[]) => {
        if (inQuery()) {
          if (field === 'events' && name === 'on') throw queryViolation()
          return Promise.reject(queryViolation())
        }
        return Reflect.apply(method, service, args)
      }
    }
    Object.defineProperty(guarded, field, { value: Object.freeze(Object.create(Object.getPrototypeOf(service), descriptors)) })
  }
  return Object.freeze(guarded)
}
