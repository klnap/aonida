import { actorFor } from 'aonida/contracts/actor'
import type { TrustedActor } from 'aonida/contracts/actor'
import type { OperationContext } from '../../../content/contracts.js'

export function actorOperationContext(
  actor: TrustedActor,
  source: NonNullable<OperationContext['source']>,
  restrictedPermissions?: readonly string[],
): OperationContext {
  const authorization: NonNullable<OperationContext['authorization']> = actor.type === 'user' ? {
    roles: Object.freeze([...(actor.roles ?? [])]),
    permissions: Object.freeze([...actor.permissions]),
    superAdmin: actor.superAdmin,
  } : {
    roles: Object.freeze([]),
    permissions: Object.freeze([...(restrictedPermissions ?? actor.access.permissions)]),
    superAdmin: false,
    models: actor.access.models === '*' ? '*' : Object.freeze([...actor.access.models]),
    locales: actor.access.locales === '*' ? '*' : Object.freeze([...actor.access.locales]),
  }
  return Object.freeze({ source, actor: Object.freeze(actorFor(actor)), authorization: Object.freeze(authorization) })
}
