import type { TrustedPrincipal } from '@aonida/runtime'

/** Bind a transport request to the managed application's current, verified principal context. */
export type RunManagedRequest = <T>(
  principal: TrustedPrincipal | undefined,
  source: 'studio' | 'local-api',
  work: (principal: TrustedPrincipal | undefined) => T | Promise<T>,
) => Promise<T>
