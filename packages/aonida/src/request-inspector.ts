import { operationalLogger, type Logger } from './logging.js'

const defaultCapacity = 128
const maxDurationMs = 300_000

export interface RequestInspectorSpan {
  readonly requestId: string
  readonly component: string
  readonly event: string
  readonly outcome?: string
  readonly operation?: string
  readonly owner?: string
  readonly durationMs: number
}

export interface RequestInspectorTrace {
  readonly requestId: string
  readonly spans: readonly RequestInspectorSpan[]
  /** Full interval from the first observed span start to the last observed span end. */
  readonly wallMs: number
  /** Union of observed intervals. Nested spans are counted once. */
  readonly observedWorkMs: number
  /** Sum of span durations minus their interval union. This includes nested work. */
  readonly overlapMs: number
  readonly database: {
    readonly status: 'unavailable'
    readonly reason: 'query-observer-has-no-request-timing'
  }
  readonly nPlusOne: { readonly status: 'insufficient-evidence' }
}

const traceOperations = new Set([
  'find', 'findOne', 'findById', 'count', 'aggregate', 'create', 'update', 'delete',
  'publish', 'unpublish', 'read', 'write', 'query', 'mutation',
])

/** A bounded trace window owned by one development session. Raw log entries are never retained. */
export function createRequestInspector(options: {
  readonly development: boolean
  readonly sessionId: string
  readonly capacity?: number
  readonly now?: () => number
}) {
  const capacity = options.capacity ?? defaultCapacity
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 4096)
    throw new RangeError('Request Inspector capacity must be between 1 and 4096.')
  let sessionId = options.sessionId
  const spans: {
    readonly span: RequestInspectorSpan
    readonly startedAt: number
    readonly endedAt: number
  }[] = []
  let dropped = 0

  const record: Logger = operationalLogger((entry) => {
    if (
      !options.development ||
      !sessionId ||
      typeof entry.durationMs !== 'number' ||
      entry.durationMs > maxDurationMs
    )
      return
    const requestId = entry.requestId ?? entry.correlationId
    if (
      typeof requestId !== 'string' ||
      typeof entry.component !== 'string' ||
      typeof entry.event !== 'string'
    )
      return
    const endedAt = options.now?.() ?? performance.now()
    const span: RequestInspectorSpan = {
      requestId,
      component: entry.component,
      event: entry.event,
      ...(typeof entry.outcome === 'string' ? { outcome: entry.outcome } : {}),
      ...(typeof entry.operation === 'string' && traceOperations.has(entry.operation) ? { operation: entry.operation } : {}),
      ...(typeof entry.owner === 'string' ? { owner: entry.owner } : {}),
      durationMs: entry.durationMs,
    }
    if (spans.length === capacity) {
      spans.shift()
      dropped++
    }
    spans.push({ span, startedAt: endedAt - entry.durationMs, endedAt })
  })

  return {
    record,
    setSession(next: string) {
      if (next === sessionId) return
      sessionId = next
      spans.length = 0
      dropped = 0
    },
    traces(): readonly RequestInspectorTrace[] {
      const byRequest = new Map<string, typeof spans>()
      for (const item of spans) {
        const group = byRequest.get(item.span.requestId) ?? []
        group.push(item)
        byRequest.set(item.span.requestId, group)
      }
      return [...byRequest].map(([requestId, observed]) => {
        const intervals = observed
          .map((item) => [item.startedAt, item.endedAt] as const)
          .sort((a, b) => a[0] - b[0])
        let unionMs = 0,
          start = intervals[0]![0],
          end = intervals[0]![1]
        for (const interval of intervals.slice(1)) {
          if (interval[0] > end) {
            unionMs += end - start
            start = interval[0]
            end = interval[1]
          } else end = Math.max(end, interval[1])
        }
        unionMs += end - start
        const wallMs = end - intervals[0]![0]
        const summedMs = observed.reduce((sum, item) => sum + item.span.durationMs, 0)
        return {
          requestId,
          spans: observed.map((item) => item.span),
          wallMs: Math.round(wallMs),
          observedWorkMs: Math.round(unionMs),
          overlapMs: Math.round(Math.max(0, summedMs - unionMs)),
          database: { status: 'unavailable', reason: 'query-observer-has-no-request-timing' },
          nPlusOne: { status: 'insufficient-evidence' },
        }
      })
    },
    stats: () => ({
      enabled: options.development && Boolean(sessionId),
      spanCount: spans.length,
      dropped,
    }),
    clear() {
      spans.length = 0
      dropped = 0
    },
  }
}
