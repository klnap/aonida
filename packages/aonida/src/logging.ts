/** One structured operational event. Never put secrets, documents, payloads or connection strings in it. */
export interface LogEntry {
  readonly level: 'debug' | 'info' | 'warn' | 'error'
  readonly component: string
  readonly event: string
  readonly message?: string
  /** A safe, stable error code, not an exception message. */
  readonly code?: string
  readonly requestId?: string
  readonly durationMs?: number
  readonly [field: string]: string | number | boolean | undefined
}

/** Receives entries synchronously. The application is silent unless the application supplies one. */
export type Logger = (entry: LogEntry) => void

const labels = new Set(['component', 'event', 'operation', 'owner', 'outcome', 'retryClass'])
const measurements = new Set(['durationMs', 'remainingMs', 'attempt', 'count', 'models', 'recipients', 'dropped'])
const references = new Set(['requestId', 'correlationId', 'executionId', 'jobId', 'runId', 'eventId'])
const reference = /^(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|op_[0-7][0-9a-hjkmnp-tv-z]{25}|request-[0-9]{1,16})$/i

/** Restrict both custom sinks and JSON output to operational fields. Never inspect error causes. */
export function operationalLogger(sink?: Logger, correlation?: () => string | undefined): Logger {
  if (!sink) return () => undefined
  return entry => {
    try {
      const fields: Record<string, string | number> = Object.create(null)
      for (const key of Object.keys(entry).slice(0, 64)) {
        const value = Object.getOwnPropertyDescriptor(entry, key)?.value
        if (typeof value === 'string') {
          if (key === 'level' && /^(debug|info|warn|error)$/.test(value) ||
            labels.has(key) && /^[a-zA-Z][\w.-]{0,79}$/.test(value) ||
            key === 'code' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ||
            references.has(key) && reference.test(value)) fields[key] = value
        } else if (measurements.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          fields[key] = value
        }
      }
      if (!fields.level || !fields.component || !fields.event) return
      const current = correlation?.()
      if (current && reference.test(current)) fields.correlationId = current
      const result: unknown = sink(fields as unknown as LogEntry)
      if (result instanceof Promise) void result.catch(() => undefined)
    } catch { /* Diagnostics cannot change the outcome of the operation being observed. */ }
  }
}

/** One JSON object per line. Defaults to stderr so stdout stays free for protocols. */
export function jsonLogger(write: (line: string) => void = line => { process.stderr.write(line) }): Logger {
  return operationalLogger(entry => write(JSON.stringify({ ...entry, time: new Date().toISOString() }) + '\n'))
}
