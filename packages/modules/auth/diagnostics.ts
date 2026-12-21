import type { Logger } from 'aonida/logging'

type Signal = 'identity.loaded' | 'identity.reused' | 'identity.denied' | 'rate.denied'
  | 'sessions.revoked' | 'session.revoked' | 'grants.hit' | 'grants.compiled' | 'grants.bypassed'
  | 'hash.queued' | 'hash.saturated'

// Fixed labels only. Report the first occurrence and every 256th one per instance.
// These are operational samples, never an audit trail or an authorization input.
export function authDiagnostics(logger?: Logger) {
  const counts = new Map<Signal, number>()
  return (event: Signal) => {
    if (!logger) return
    const count = (counts.get(event) ?? 0) + 1
    counts.set(event, count)
    if (count === 1 || count % 256 === 0) {
      try { logger({ level: 'debug', component: 'authentication', event, count }) }
      catch { /* Logging failures cannot change an admission or a committed result. */ }
    }
  }
}
