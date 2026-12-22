import type { Module } from 'aonida/models/types'
import { createAccessManagementAPI } from './access-management.js'
import { PermissionRegistry } from './permissions.js'
import { createAuthentication } from './authentication.js'
import { createAuthenticationEmailService } from './email.js'

/** Only the bootstrap host receives infrastructure factories. Public methods never return evidence. */
export function securityComposition(declare: typeof Module) {
  const identity = declare({
    name: 'auth',
    description: 'Verified session and credential identity',
    api: ({ app }) => ({ current: () => app.auth.actor }),
  })
  const access = declare({
    name: 'rbac',
    modules: { required: ['auth'] },
    description: 'Permission catalog and effective access',
    api: ({ app }) => ({
      permissions: () => {
        const actor = app.auth.actor
        return actor?.type === 'user' ? actor.permissions : undefined
      },
    }),
  })
  return Object.freeze({
    auth: Object.freeze({ declaration: identity, open: createAuthentication, email: createAuthenticationEmailService }),
    rbac: Object.freeze({ declaration: access, catalog: PermissionRegistry, open: createAccessManagementAPI }),
  })
}
