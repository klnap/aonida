import type { Permission } from '../services/authorization/index.js'

export interface ManagementCredentialCreateInput {
  readonly kind?: 'secret' | 'publishable'
  readonly name: string
  readonly expiresInDays: number | null
  readonly permissions: readonly string[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
  readonly contentGrants?: readonly import("../services/authorization/index.js").PublishableModelGrant[]
  readonly fieldGrants?: readonly import("../services/authorization/index.js").SecretFieldGrant[]
}
export type ManagementCredentialUpdateInput = Omit<ManagementCredentialCreateInput, 'kind'>

/** Safe metadata only: the secret and its hash are never part of it. */
export interface ManagementCredential {
  readonly id: string
  readonly kind: 'secret' | 'publishable'
  readonly name: string
  /** The first characters of the secret, for recognition. */
  readonly prefix: string | null
  readonly status: 'active' | 'revoked' | 'expired'
  readonly createdAt: string
  readonly expiresAt: string | null
  readonly lastUsedAt: string | null
  /** Who issued it. The credential never acts as the issuer. */
  readonly issuer: { readonly id: string; readonly name: string; readonly email: string } | null
  readonly permissions: readonly string[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
  readonly contentGrants?: readonly import("../services/authorization/index.js").PublishableModelGrant[]
  readonly fieldGrants?: readonly import("../services/authorization/index.js").SecretFieldGrant[]
}
export interface ManagementCredentialListResponse { readonly contractVersion: 1; readonly credentials: readonly ManagementCredential[] }
export interface ManagementCredentialCreateResponse { readonly contractVersion: 1; readonly credential: ManagementCredential; /** The complete secret, returned only now. */ readonly secret: string }
export interface ManagementCredentialRevokeResponse { readonly contractVersion: 1; readonly revoked: true; readonly id: string }
export interface ManagementCredentialRotateResponse { readonly contractVersion: 1; readonly credential: ManagementCredential; readonly secret: string }
export interface ManagementCredentialUpdateResponse { readonly contractVersion: 1; readonly credential: ManagementCredential }

export interface ManagementApplicationRegisterInput {
  readonly name: string
  /** Exact HTTPS redirect URIs, or http loopback ones for local clients. */
  readonly redirectUris: readonly string[]
}

/** One administrator's consent for an application: what it may do through Remote MCP, and nothing else. */
export interface ManagementApplicationGrant {
  readonly administrator: { readonly id: string; readonly name: string; readonly email: string }
  readonly permissions: readonly Permission[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
  /** The application may obtain refresh tokens, so it keeps access until the grant is removed. */
  readonly offlineAccess: boolean
  readonly grantedAt: string
}

/** Safe metadata of a registered OAuth application. Client secrets, tokens and hashes are never part of it. */
export interface ManagementApplication {
  readonly id: string
  readonly name: string
  readonly redirectUris: readonly string[]
  readonly registeredAt: string
  readonly grants: readonly ManagementApplicationGrant[]
}
export interface ManagementApplicationListResponse {
  readonly contractVersion: 1
  /** Whether Remote MCP is enabled for this installation, its canonical resource URL and the permissions it may ever grant. */
  readonly remote: { readonly enabled: boolean; readonly resource: string | null; readonly permissions: readonly Permission[] }
  readonly applications: readonly ManagementApplication[]
}
export interface ManagementApplicationRegisterResponse { readonly contractVersion: 1; readonly application: ManagementApplication }
export interface ManagementApplicationRemoveResponse { readonly contractVersion: 1; readonly removed: true; readonly id: string }
