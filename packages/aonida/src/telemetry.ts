import { operationalLogger, type LogEntry, type Logger } from './logging.js'

/** One app owns each queue. Exporters should stop outstanding I/O on abort. */
export type TelemetrySink = (entry: LogEntry, signal: AbortSignal) => void | Promise<void>

const capacity = 128
const drainMs = 250

export function createTelemetry(sink: TelemetrySink) {
  const pending: LogEntry[] = []
  const controller = new AbortController()
  let dropped = 0, delivered = 0, outstanding = 0
  let draining: Promise<void> | undefined
  let closing: Promise<void> | undefined
  const jobs = { enqueued: 0, completed: 0, failed: 0, leaseLost: 0, retries: 0 }
  // Cumulative buckets in milliseconds, independent of job, user and request IDs.
  const durations = { le10: 0, le100: 0, le1000: 0, total: 0 }

  async function drain() {
    while (pending.length && !controller.signal.aborted) {
      const entry = pending.shift()!
      try {
        await sink(entry, controller.signal)
        if (!controller.signal.aborted) delivered++
      } catch {
        if (!controller.signal.aborted) dropped++
      }
      if (!controller.signal.aborted) outstanding--
    }
    draining = undefined
  }

  const record: Logger = operationalLogger(entry => {
    if (closing) return
    if (entry.component === 'jobs') {
      if (entry.event === 'enqueued') jobs.enqueued++
      if (entry.event === 'attempt.finished') {
        const outcome = entry.outcome
        if (outcome === 'completed' || outcome === 'failed' || outcome === 'leaseLost') jobs[outcome]++
        if (entry.retryClass === 'scheduled') jobs.retries++
        if (typeof entry.durationMs === 'number') {
          durations.total++
          if (entry.durationMs <= 10) durations.le10++
          if (entry.durationMs <= 100) durations.le100++
          if (entry.durationMs <= 1000) durations.le1000++
        }
      }
    }
    if (outstanding >= capacity) { dropped++; return }
    outstanding++
    pending.push(entry)
    draining ??= Promise.resolve().then(drain)
  })

  async function close() {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([draining, new Promise<void>(resolve => { timer = setTimeout(resolve, drainMs) })])
    } finally {
      clearTimeout(timer)
      dropped += outstanding
      outstanding = pending.length = 0
      controller.abort()
    }
  }

  return {
    record,
    stats: () => ({ delivered, dropped, outstanding, jobs: { ...jobs }, attemptDurationMs: { ...durations } }),
    close: () => closing ??= close(),
  }
}
