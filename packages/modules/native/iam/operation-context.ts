import { principalActor } from '../../../runtime/src/principal.js'
import type { TrustedPrincipal } from '../../../runtime/src/principal.js'
import type { OperationContext } from '../content/types.js'

export function principalOperationContext(
  principal: TrustedPrincipal,
  source: NonNullable<OperationContext['source']>,
  restrictedPermissions?: readonly string[],
): OperationContext {
  const authorization: NonNullable<OperationContext['authorization']> = principal.type === 'user' ? {
    roles: Object.freeze([...(principal.roles ?? [])]),
    permissions: Object.freeze([...principal.permissions]),
    superAdmin: principal.superAdmin,
  } : {
    roles: Object.freeze([]),
    permissions: Object.freeze([...(restrictedPermissions ?? principal.access.permissions)]),
    superAdmin: false,
    models: principal.access.models === '*' ? '*' : Object.freeze([...principal.access.models]),
    locales: principal.access.locales === '*' ? '*' : Object.freeze([...principal.access.locales]),
  }
  return Object.freeze({ source, actor: Object.freeze(principalActor(principal)), authorization: Object.freeze(authorization) })
}
