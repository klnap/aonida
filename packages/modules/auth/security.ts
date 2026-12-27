import { policy } from './configuration.js'
import type { TrustedActor } from 'aonida/contracts/actor'
import type { CompiledModel } from 'aonida/models/schema'
import type { Authentication } from './authentication.js'
import { actorOperationContext } from './operation-context.js'
import { allSecretFieldPermissions } from './field-access.js'
import { authorizeAccess } from './authorization.js'
import { authorizeApplicationDocument } from './application-documents.js'
import { authorizeMediaAccess } from './management-policy.js'
import type { Module } from 'aonida/models/types'
import { createAccessManagementAPI } from './access-management.js'
import { PermissionRegistry } from './permissions.js'
import { accountActions } from './account-actions.js'
import { credentialPolicy } from './credential-policy.js'
import { createAuthentication, attemptLimiter, ConsentError, ProvisioningError } from './authentication.js'
import { createAuthenticationEmailService } from './email.js'

function bindIdentity(authentication: Authentication, models: readonly CompiledModel[]) {
  function project(actor: Extract<TrustedActor, { type: 'user' }>) {
    return Object.freeze({ id: actor.id, name: actor.name, email: actor.email, ...authentication.profileNames(actor) })
  }
  const profiles = new WeakMap<TrustedActor, ReturnType<typeof project>>()
  return Object.freeze({
    profile(actor?: TrustedActor) {
      if (actor?.type !== 'user' || !authentication.isTrustedActor(actor)) return undefined
      let value = profiles.get(actor)
      if (!value) {
        value = project(actor)
        profiles.set(actor, value)
      }
      return value
    },
    context(actor: TrustedActor, source: 'local-api' | 'studio') {
      return actorOperationContext(actor, source,
        actor.type === 'user' ? undefined : allSecretFieldPermissions(models, actor))
    },
    async authenticate(request: Request, provider?: string) {
      if (provider !== undefined) return authentication.external(request, provider)
      const result = await authentication.actor(request)
      return result.status === 'forbidden' && !request.headers.has('x-api-key') ? authentication.roleActor(request) : result
    },
    authorizeAccess,
    authorizeApplicationDocument,
    authorizeMediaAccess,
  })
}

/** Only the bootstrap host receives infrastructure factories. Public methods never return evidence. */
export function securityComposition(declare: typeof Module) {
  const identity = declare({
    name: 'auth',
    dashboardEntry: 'aonida/dashboard/modules/auth',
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
    auth: Object.freeze({
      declaration: identity, policy, bindIdentity, open: createAuthentication, email: createAuthenticationEmailService,
      admin: Object.freeze({ accountActions, credentialPolicy, attemptLimiter, ConsentError, ProvisioningError }),
    }),
    rbac: Object.freeze({ declaration: access, catalog: PermissionRegistry, open: createAccessManagementAPI }),
  })
}
