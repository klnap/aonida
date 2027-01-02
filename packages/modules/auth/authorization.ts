import type { CompiledModel } from "aonida/models/schema"
import type { HumanActor, TrustedActor } from 'aonida/contracts/actor'

/**
 * Native, deny-by-default capabilities for machine credentials. Humans are authorized by the explicit administrator
 * grant instead. Publication, deletion, translation (which sends content to an external provider) and configuration
 * writes are separate from ordinary document writes, so no write permission implies another.
 */
export const permissions = [
  'tags:read', 'tags:create', 'tags:update', 'tags:move', 'tags:delete', 'tags:merge', 'tags:assignments-read', 'tags:assign', 'tags:remove', 'tags:bulk',
  'schema:read', 'documents:read', 'documents:write', 'documents:delete',
  'publication:publish', 'publication:unpublish', 'publication:schedule', 'publication:schedule-unpublish',
  'publication:schedule-manage', 'publication:schedule-manage-any', 'publication:schedule-retry', 'revisions:read', 'revisions:restore',
  'references:read', 'trash:read', 'trash:write', 'media:read', 'media:write', 'media:delete',
  'translation:generate', 'configuration:read', 'configuration:write', 'content:read', 'content:draft',
  'teams:read', 'teams:write', 'scheduling-settings:read', 'scheduling-settings:write',
  'presentation:use', 'presentation:share',
  'redirects:read', 'redirects:create', 'redirects:update', 'redirects:delete', 'redirects:resolve',
  'redirects:scopes-read', 'redirects:scopes-create', 'redirects:scopes-update', 'redirects:scopes-delete',
  'transfer:import', 'transfer:export',
] as const
export type Permission = typeof permissions[number]

export type PublishableOperation = 'find' | 'findOne' | 'findById' | 'singleton' | 'count'
export interface PublishableFieldGrant {
  readonly path: string
  readonly read: boolean
  readonly filter: boolean
  readonly sort: boolean
  readonly search: boolean
}
export interface PublishableModelGrant {
  readonly model: string
  readonly locales: '*' | readonly string[]
  readonly operations: readonly PublishableOperation[]
  readonly fields: readonly PublishableFieldGrant[]
}
export interface SecretFieldGrant {
  readonly model: string
  readonly fields: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[]
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (permissions as readonly string[]).includes(value)
}

/** What a credential grants. Models and locales are explicit: `*` means all, a list means only those, and nothing is implied. */
export interface MachineAccess {
  /** Framework permissions and schema-registered field capabilities. */
  readonly permissions: readonly string[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
  readonly content?: readonly PublishableModelGrant[]
  /** Optional for compatibility with credentials issued before field scoping was available. */
  readonly fields?: readonly SecretFieldGrant[]
}

/** What an operation needs. Every Management operation declares one; an operation without a rule is denied to machines. */
export interface AccessRule {
  /** `human` operations (credentials, provisioning, operations, bulk changes, registry mutations) never accept a machine or delegated client. */
  readonly permission: Permission | 'human'
  /** Requires a signed-in user actor in addition to the declared registered permission. */
  readonly humanOnly?: true
  /** The request names one model in its path. */
  readonly model?: true
  /** Where the single locale comes from. A locale-restricted credential must name a permitted one explicitly. */
  readonly locale?: 'query' | 'body' | 'path'
  /** Source and target locales in the body (translation). */
  readonly locales?: 'source-target'
  /** The result or effect spans every locale, so only a credential with all locales may use it. */
  readonly allLocales?: true
  /** The result or effect spans models (references, trash, configuration), so only a credential with all models may use it. */
  readonly allModels?: true
  /** The write may touch Shared fields, which belong to every locale: restricted credentials must write the localized scope only. */
  readonly shared?: true
  /** A catalog query naming upload collections in `models`. */
  readonly mediaModels?: true
  /** Selected content is returned and may be applied, so every field needs read and write capability. */
  readonly fieldAccess?: true
  /** Additional operation-level permissions that must also be present. */
  readonly additionalPermissions?: readonly Permission[]
  /** Draft perspective is separately granted; absent stage has the Management API's draft default. */
  readonly draft?: true
}

export interface AccessContext {
  readonly model?: string
  readonly locale?: string
  readonly locales?: readonly string[]
  readonly models?: readonly string[]
  readonly scope?: string
  readonly includeShared?: boolean
  readonly stage?: string
  readonly fieldPermissions?: readonly { readonly read: string; readonly write: string }[]
  /** Additional server-derived field identities from the Secret Key field matrix. */
  readonly grantedFieldPermissions?: readonly string[]
}

export type AccessDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: string }

const deny = (reason: string): AccessDecision => ({ allowed: false, reason })

export type OperationAccess = Omit<AccessRule, 'permission' | 'additionalPermissions'> & {
  readonly permission: AccessRule['permission'] | `${string}:${string}`
  readonly additionalPermissions?: readonly `${string}:${string}`[]
}

export function authorizeAccess(actor: TrustedActor, rule: OperationAccess | undefined, context: AccessContext): AccessDecision {
  if (actor.type === 'user') {
    if (actor.superAdmin) return { allowed: true }
    if (!rule || rule.permission === 'human') return deny('This operation is available to the protected Super Admin only.')
    if (!actor.permissions.includes(rule.permission)) return deny(`The user lacks the ${rule.permission} permission.`)
    for (const permission of rule.additionalPermissions ?? []) if (!actor.permissions.includes(permission)) return deny(`The user lacks the ${permission} permission.`)
    if (rule.fieldAccess) {
      if (!context.fieldPermissions?.length) return deny('Name at least one permitted field for translation.')
      for (const field of context.fieldPermissions) {
        if (!actor.permissions.includes(field.read)) return deny('The user cannot read every selected field.')
        if (!actor.permissions.includes(field.write)) return deny('The user cannot write every selected field.')
      }
    }
    return { allowed: true }
  }
  if (!rule || rule.humanOnly) return deny('This operation is not available to credentials.')
  if (rule.permission === 'human') return deny('This operation is available to signed-in administrators only.')
  const { access } = actor
  if (!access.permissions.includes(rule.permission)) return deny(`The credential lacks the ${rule.permission} permission.`)
  for (const permission of rule.additionalPermissions ?? []) if (!access.permissions.includes(permission)) return deny(`The credential lacks the ${permission} permission.`)
  if (rule.draft && context.stage !== 'published' && !access.permissions.includes('content:draft') &&
    !(actor.type === 'machine' && actor.kind === 'secret' && access.fields === undefined)) {
    return deny('The credential lacks the content:draft permission for the working perspective.')
  }
  const allowsModel = (model: string) => access.models === '*' || access.models.includes(model)
  const allowsLocale = (locale: string) => access.locales === '*' || access.locales.includes(locale)
  if (rule.allModels && access.models !== '*') return deny('This operation spans models and needs a credential with all models.')
  if (rule.allLocales && access.locales !== '*') return deny('This operation spans locales and needs a credential with all locales.')
  if (rule.model && (!context.model || !allowsModel(context.model))) return deny('The credential does not include this model.')
  if (rule.mediaModels && access.models !== '*') {
    if (!context.models?.length || !context.models.every(allowsModel)) return deny('Name the permitted collections in the model filter.')
  }
  if (rule.locale && access.locales !== '*' && (!context.locale || !allowsLocale(context.locale))) return deny('Name a locale the credential includes.')
  if (rule.locales && access.locales !== '*' && !(context.locales?.length === 2 && context.locales.every(allowsLocale))) return deny('Both locales must be included in the credential.')
  if (rule.fieldAccess) {
    if (!context.fieldPermissions?.length) return deny('Name at least one permitted field for translation.')
    const fieldGrants = new Set([...access.permissions, ...(context.grantedFieldPermissions ?? [])])
    for (const field of context.fieldPermissions) {
      if (!fieldGrants.has(field.read)) return deny('The credential cannot read every selected field.')
      if (!fieldGrants.has(field.write)) return deny('The credential cannot write every selected field.')
    }
  }
  if (rule.shared && access.locales !== '*' && (context.scope !== 'localized' || context.includeShared === true)) return deny('A locale-restricted credential may only write the localized scope, because Shared fields belong to every locale.')
  return { allowed: true }
}

/** A server-derived human role grant check for dynamic model, field and module permission IDs. */
export function authorizeHumanPermissions(actor: HumanActor, required: readonly string[], any = false): AccessDecision {
  if (actor.superAdmin) return { allowed: true }
  if (!required.length || required.some(id => typeof id !== 'string' || !id)) return deny('This operation has no registered permission requirement.')
  const granted = new Set(actor.permissions)
  const allowed = any ? required.some(permission => granted.has(permission)) : required.every(permission => granted.has(permission))
  return allowed ? { allowed: true } : deny('The user lacks one or more required permissions.')
}

export function canReadEditorialDocument(actor: HumanActor, model: CompiledModel, stage: 'draft' | 'published'): boolean {
  const modelName = model.id.toLowerCase()
  return authorizeHumanPermissions(actor, [
    'documents:read', `model.${modelName}:read`,
    ...(stage === 'published' ? ['publication:publish', `model.${modelName}:publish`] : []),
  ]).allowed
}
