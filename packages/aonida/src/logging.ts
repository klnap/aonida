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

/** One JSON object per line. Defaults to stderr so stdout stays free for protocols. */
export function jsonLogger(write: (line: string) => void = line => { process.stderr.write(line) }): Logger {
  return entry => {
    const fields: Record<string, string | number | boolean> = Object.create(null)
    try {
      for (const key of Object.keys(entry).slice(0, 64)) {
        if (!/^[\w.-]{1,80}$/.test(key) || /password|token|secret|credential|encryption|^keys?$|index.?key|api.?key|authorization|cookie|payload|sql|stack|database.?url/i.test(key)) continue
        if (key === 'frames' && process.env.NODE_ENV !== 'development') continue
        const value = Object.getOwnPropertyDescriptor(entry, key)?.value
        if (typeof value === 'string') fields[key] = value.slice(0, 2048)
        else if (typeof value === 'boolean' || Number.isFinite(value)) fields[key] = value
      }
    } catch { fields.code = 'INVALID_LOG_ENTRY' }
    write(`${JSON.stringify({ ...fields, time: new Date().toISOString() })}\n`)
  }
}
