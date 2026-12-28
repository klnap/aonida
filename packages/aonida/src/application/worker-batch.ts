import type { App } from './instance.js'

/** Queue wakeups and reconciliation polls share the worker's admission limits. */
export function workerBatch(processJobs: App['processJobs'], limit: number, shutdown: AbortSignal): App['processJobs'] {
  return options => processJobs({
    ...options,
    limit: Math.min(options?.limit ?? limit, limit),
    signal: options?.signal ? AbortSignal.any([shutdown, options.signal]) : shutdown,
  })
}
