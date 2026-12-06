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

/** Receives entries synchronously. The CMS is silent unless the application supplies one. */
export type Logger = (entry: LogEntry) => void

/** One JSON object per line. Defaults to stderr so stdout stays free for protocols. */
export function jsonLogger(write: (line: string) => void = line => { process.stderr.write(line) }): Logger {
  return entry => { write(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`) }
}
