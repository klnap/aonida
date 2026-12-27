import type { TrustedActor } from 'aonida/contracts/actor'
import type { Authentication } from '../services/authentication/index.js'
import type { AccessManagementAPI } from '../services/authorization/access-management.js'

export interface AuthContext {
  readonly authentication: Authentication
  readonly access: AccessManagementAPI
  readonly origin: string
  readonly readOnly: boolean
  assertWritable(): void
  request(): Request | undefined
  actor(): TrustedActor | Readonly<{ type: 'worker'; id: string; initiatedBy?: string }> |
    Readonly<{ type: 'system'; id: 'system' }> | undefined
  profile(): Readonly<{ id: string; name: string; email: string; firstName?: string; lastName?: string }> | undefined
}
