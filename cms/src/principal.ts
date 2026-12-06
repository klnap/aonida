/**
 * The only identity the CMS domain sees. Authentication (Better Auth in the Playground) establishes it and
 * TBD grants it; the Core never receives or depends on an authentication session object.
 */
export interface TrustedPrincipal {
  readonly type: 'user'
  /** Stable actor identity recorded in activity, revisions and comments. */
  readonly id: string
  readonly name: string
  readonly email: string
  /** Explicit administrator grant held by TBD. Authenticated users without it are denied. */
  readonly administrator: boolean
}

/** The existing operation-context actor for a trusted principal. */
export function principalActor(principal: TrustedPrincipal): { readonly type: 'user'; readonly id: string } {
  return { type: 'user', id: principal.id }
}
