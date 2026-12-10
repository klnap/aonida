import type { MachineAccess } from '../../modules/native/iam/authorization.js'

/**
 * The only identities the CMS domain sees. Authentication (Better Auth in the PostgreSQL integration) establishes
 * them and the framework authorizes them; the Core never receives or depends on an authentication session or credential object.
 */
export interface HumanPrincipal {
  readonly type: 'user'
  /** Stable actor identity recorded in activity, revisions and comments. */
  readonly id: string
  readonly name: string
  readonly email: string
  /** Super Admin bypass, derived only from the protected administrator grant in server state. */
  readonly superAdmin: boolean
  /** Current role permissions loaded from persistence for this request. Never accepted from a caller. */
  readonly permissions: readonly string[]
  /** Current assigned role identifiers, loaded with the permissions for this request. */
  readonly roles?: readonly string[]
}

/**
 * A scoped programmatic credential acting as itself. It never becomes the human who issued it and never inherits
 * that human's administrator authority: its access is exactly what the credential records.
 */
export interface MachinePrincipal {
  readonly type: 'machine'
  readonly kind?: 'secret' | 'publishable'
  /** `key:<credential id>`, the actor identity recorded for its actions. */
  readonly id: string
  readonly name: string
  readonly access: MachineAccess
}

/**
 * A registered OAuth client acting through one administrator's explicit consent (Remote MCP). It is neither that
 * administrator's session nor an API key: its access is the intersection of the verified token scopes, the persisted
 * grant, the installation's remote-access policy and the consenting administrator's current authorization.
 */
export interface DelegatedPrincipal {
  readonly type: 'delegated'
  /** `grant:<client id>:<administrator id>`, the actor identity recorded for its actions. */
  readonly id: string
  readonly name: string
  readonly clientId: string
  /** The administrator who consented. Recorded for attribution only; never an authority source. */
  readonly grantedBy: string
  readonly access: MachineAccess
}

/** Principals that act within recorded access instead of the administrator grant. */
export type RestrictedPrincipal = MachinePrincipal | DelegatedPrincipal

export type TrustedPrincipal = HumanPrincipal | MachinePrincipal | DelegatedPrincipal

/** The existing operation-context actor for a trusted principal. Machines are recorded as integrations. */
export function principalActor(principal: TrustedPrincipal): { readonly type: 'user' | 'integration'; readonly id: string } {
  return principal.type === 'user' ? { type: 'user', id: principal.id } : { type: 'integration', id: principal.id }
}
