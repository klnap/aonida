import type { TrustedActor } from 'aonida/internal'

/** Bind a transport request to the application's current, verified actor context. */
export type RunAppRequest = <T>(
  actor: TrustedActor | undefined,
  source: 'studio' | 'local-api',
  work: (actor: TrustedActor | undefined) => T | Promise<T>,
  correlationId?: string,
  request?: Request,
) => Promise<T>
