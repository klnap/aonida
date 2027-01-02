import { fail } from "aonida/errors"
import { authorizeAccess, permissions } from './authorization.js'
import type { AccessContext, AccessRule } from './authorization.js'
import type { CompiledField } from "aonida/models/schema"
import type { TrustedActor } from 'aonida/contracts/actor'
import type { Field, Module, Model, PermissionDefinition } from 'aonida/models/types'
import { permissionNamespace } from './permission-owners.js'

const labels: Readonly<Record<string, string>> = {
  'tags:read': 'Read tags',
  'tags:create': 'Create tags',
  'tags:update': 'Update tags',
  'tags:move': 'Move tags',
  'tags:delete': 'Delete tags',
  'tags:merge': 'Merge tags',
  'tags:assignments-read': 'Read tag assignments',
  'tags:assign': 'Assign tags',
  'tags:remove': 'Remove tags',
  'tags:bulk': 'Bulk tag operations',
  'schema:read': 'Read schema', 'documents:read': 'Read content', 'documents:write': 'Edit content',
  'documents:delete': 'Delete content', 'publication:publish': 'Publish content', 'publication:unpublish': 'Unpublish content',
  'publication:schedule': 'Schedule publication', 'publication:schedule-unpublish': 'Schedule unpublication',
  'publication:schedule-manage': 'Manage publication schedules', 'publication:schedule-manage-any': 'Manage all publication schedules',
  'publication:schedule-retry': 'Retry failed publication schedules',
  'revisions:read': 'Read revision history', 'revisions:restore': 'Restore revisions', 'references:read': 'Read references',
  'trash:read': 'Read trash', 'trash:write': 'Manage trash', 'media:read': 'Read media', 'media:write': 'Manage media',
  'media:delete': 'Delete media', 'translation:generate': 'Generate translations',
  'configuration:read': 'Read configuration', 'configuration:write': 'Manage configuration',
  'content:read': 'Read Content API', 'content:draft': 'Read Content API drafts',
  'scheduling-settings:read': 'Read scheduling defaults', 'scheduling-settings:write': 'Manage scheduling defaults',
  'teams:read': 'Read teams', 'teams:write': 'Manage teams',
  'presentation:use': 'Use Presentation', 'presentation:share': 'Share Presentation previews',
}
const groups: Readonly<Record<string, string>> = {
  tags: 'content', schema: 'system', documents: 'content', publication: 'content', revisions: 'content', references: 'content',
  trash: 'content', media: 'media', translation: 'content', configuration: 'system', teams: 'access', content: 'content', 'scheduling-settings': 'system', presentation: 'content',
}

/** Metadata for the existing stable Framework permission identities. */
const moduleOwnedPermissions = new Set(['transfer:import', 'transfer:export', 'redirects:read', 'redirects:create', 'redirects:update', 'redirects:delete', 'redirects:resolve', 'redirects:scopes-read', 'redirects:scopes-create', 'redirects:scopes-update', 'redirects:scopes-delete'])
export const corePermissions: readonly PermissionDefinition[] = permissions.filter(id => !moduleOwnedPermissions.has(id)).map(id => {
  const [resource, action] = id.split(':') as [string, string]
  return { id, resource, action, label: labels[id]!, group: groups[resource]!, ...(id === 'configuration:write' ? { protected: true } : {}) }
})

/**
 * One immutable, runtime-local registry used by authorization integrations and capability projections.
 * The registry describes possible capabilities; persistence and role assignment decide who has them.
 */
export class PermissionRegistry {
  readonly #byId: ReadonlyMap<string, PermissionDefinition>
  readonly #ownerById: ReadonlyMap<string, string>

  constructor(modules: readonly Module[] = [], models: readonly Model[] = []) {
    const entries = new Map<string, PermissionDefinition>()
    const owners = new Map<string, string>()
    for (const definition of corePermissions) entries.set(definition.id, definition)
    for (const model of models) {
      addGenerated(entries, modelPermission(model.id, 'read', 'Read'), 'core')
      addGenerated(entries, modelPermission(model.id, 'create', 'Create'), 'core')
      addGenerated(entries, modelPermission(model.id, 'update', 'Update'), 'core')
      addGenerated(entries, modelPermission(model.id, 'delete', 'Delete'), 'core')
      if (model.lifecycle?.drafts) {
        addGenerated(entries, modelPermission(model.id, 'publish', 'Publish'), 'core')
        addGenerated(entries, modelPermission(model.id, 'unpublish', 'Unpublish'), 'core')
      }
      for (const field of model.fields) addFieldPermissions(entries, model.id, field, field.name)
    }
    for (const module of modules) for (const [action, label] of Object.entries(module.enabled === false ? {} : module.permissions ?? {})) {
      // The persisted transfer namespace predates the package identifier.
      const resource = module.name === 'content-transfer' ? 'transfer' : permissionNamespace(module)
      const definition = { resource, action, id: resource + ':' + action, label,
        group: module.name === 'content-transfer' ? 'content' : module.name }
      if (!module.name || action in Object.prototype || action === 'then' || action === 'prototype' ||
          resource === 'transfer' && module.name !== 'content-transfer' || resource === 'core')
        fail('INVALID_CONFIG', 'Reserved permission identity.')
      validatePermission(definition, module.name)
      if (entries.has(definition.id)) fail('INVALID_CONFIG', `Permission "${definition.id}" from module "${module.name}" is already registered.`)
      entries.set(definition.id, copyPermission(definition))
      owners.set(definition.id, module.name)
    }
    this.#byId = entries
    for (const id of entries.keys()) if (!owners.has(id)) owners.set(id, 'core')
    this.#ownerById = owners
  }

  has(id: string): boolean { return this.#byId.has(id) }
  get(id: string): PermissionDefinition | undefined {
    const definition = this.#byId.get(id)
    return definition ? copyPermission(definition) : undefined
  }
  ownerOf(id: string): string | undefined { return this.#ownerById.get(id) }
  all(): readonly PermissionDefinition[] { return [...this.#byId.values()].map(copyPermission) }
  forResource(resource: string): readonly PermissionDefinition[] {
    return this.all().filter(definition => definition.resource === resource)
  }
  /** Model action permissions and every nested field permission generated for that model. */
  forModel(modelId: string): readonly PermissionDefinition[] {
    const segment = resourceSegment(modelId)
    const modelResource = `model.${segment}`
    const fieldPrefix = `field.${segment}.`
    return this.all().filter(definition => definition.resource === modelResource || definition.resource.startsWith(fieldPrefix))
  }
}

/** Enforce that a module operation uses a permission registered by that same module.
 * Framework permissions remain available through authorizeAccess for operations that compose module and Framework grants.
 */
export function authorizeModuleAccess(
  actor: TrustedActor,
  registry: PermissionRegistry,
  moduleId: string,
  rule: AccessRule,
  context: AccessContext,
) {
  if (rule.permission !== 'human' && registry.ownerOf(rule.permission) !== moduleId) {
    return { allowed: false as const, reason: 'The operation permission is not registered by this module.' }
  }
  return authorizeAccess(actor, rule, context)
}

function validatePermission(definition: PermissionDefinition, moduleId: string): void {
  if (!definition || typeof definition !== 'object' ||
    !/^[a-z][a-zA-Z0-9._-]*$/.test(definition.resource) ||
    !/^[a-z][a-zA-Z0-9-]*$/.test(definition.action) ||
    definition.id !== `${definition.resource}:${definition.action}` ||
    !/^[a-z][a-zA-Z0-9._-]*$/.test(definition.group) ||
    !validLabel(definition.label) ||
    definition.protected !== undefined && typeof definition.protected !== 'boolean') {
    fail('INVALID_CONFIG', `Module "${moduleId}" contributed an invalid permission. Use a stable resource:action id, a group and a human-readable label.`)
  }
}

function modelPermission(model: string, action: string, verb: string): PermissionDefinition {
  const resource = `model.${resourceSegment(model)}`
  return { id: `${resource}:${action}`, resource, action, label: `${verb} ${model}`, group: 'content' }
}

function addFieldPermissions(entries: Map<string, PermissionDefinition>, model: string, field: Field, path: string, block?: string): void {
  const resource = `field.${resourceSegment(model)}.${resourceSegment(block ? `${block}.${path}` : path)}`
  addGenerated(entries, { id: `${resource}:read`, resource, action: 'read', label: `Read ${path}`, group: `model.${resourceSegment(model)}` }, 'core')
  addGenerated(entries, { id: `${resource}:write`, resource, action: 'write', label: `Edit ${path}`, group: `model.${resourceSegment(model)}` }, 'core')
  if ((field.type === 'group' || field.type === 'array') && 'fields' in field) {
    for (const child of field.fields) addFieldPermissions(entries, model, child, `${path}.${child.name}`, block)
  }
  if (field.type === 'blocks' && 'blocks' in field) {
    for (const definition of field.blocks) if (typeof definition !== 'string') {
      for (const child of definition.fields) addFieldPermissions(entries, model, child, `${path}.${child.name}`, definition.id)
    }
  }
}

/** Stable field capability identities shared by schema registration and operation authorization. */
export function fieldPermissionId(model: string, path: string, action: 'read' | 'write', block?: string): string {
  const resource = `field.${resourceSegment(model)}.${resourceSegment(block ? `${block}.${path}` : path)}`
  return `${resource}:${action}`
}

export function roleHasEveryFieldGrant(modelId: string, fields: readonly CompiledField[], grants: readonly string[], action: 'read' | 'write', parent = '', enclosingBlock?: string): boolean {
  const has = (path: string, blockId?: string) => grants.includes(fieldPermissionId(modelId, path, action, blockId))
  const complete = (field: CompiledField, path: string, blockId?: string): boolean => {
    if (!has(path, blockId)) return false
    if (field.type === 'group' || field.type === 'array') {
      return (field.fields ?? []).every(child => complete(child, `${path}.${child.name}`, blockId))
    }
    if (field.type === 'blocks') {
      return (field.blocks ?? []).every(block => block.fields.every(child => complete(child, `${path}.${child.name}`, block.id)))
    }
    return true
  }
  return fields.every(field => complete(field, parent ? `${parent}.${field.name}` : field.name, enclosingBlock))
}

export function authorizeRoleFieldWrite(modelId: string, field: CompiledField, value: unknown, grants: readonly string[], path = field.name, blockId?: string, localizedScope?: boolean): boolean {
  if (field.type !== 'group' && localizedScope !== undefined && field.localized !== localizedScope) return false
  // Replacement can remove an omitted child or an entire row without naming it.
  if ((field.type === 'array' || field.type === 'blocks') &&
      !roleHasEveryFieldGrant(modelId, [field], grants, 'write', path.split('.').slice(0, -1).join('.'), blockId)) return false
  if (!grants.includes(fieldPermissionId(modelId, path, 'write', blockId))) return false
  if (field.type === 'group') {
    if (!isRecord(value)) return value === undefined
    return Object.entries(value).every(([key, childValue]) => {
      const child = field.fields?.find(candidate => candidate.name === key)
      return child !== undefined && authorizeRoleFieldWrite(modelId, child, childValue, grants, `${path}.${key}`, blockId, localizedScope)
    })
  }
  if (field.type === 'array') {
    if (!Array.isArray(value)) return value === undefined
    return value.every(item => isRecord(item) && Object.entries(item).every(([key, childValue]) => {
      if (key === 'id') return true
      const child = field.fields?.find(candidate => candidate.name === key)
      return child !== undefined && authorizeRoleFieldWrite(modelId, child, childValue, grants, `${path}.${key}`, blockId, localizedScope)
    }))
  }
  if (field.type === 'blocks') {
    if (!Array.isArray(value)) return value === undefined
    return value.every(item => {
      if (!isRecord(item) || typeof item.type !== 'string') return false
      const block = field.blocks?.find(candidate => candidate.id === item.type)
      if (!block) return false
      return Object.entries(item).every(([key, childValue]) => {
        if (key === 'id' || key === 'type') return true
        const child = block.fields.find(candidate => candidate.name === key)
        return child !== undefined && authorizeRoleFieldWrite(modelId, child, childValue, grants, `${path}.${key}`, block.id, localizedScope)
      })
    })
  }
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function addGenerated(entries: Map<string, PermissionDefinition>, definition: PermissionDefinition, owner: string): void {
  validatePermission(definition, owner)
  if (entries.has(definition.id)) fail('INVALID_CONFIG', `Permission "${definition.id}" is already registered.`)
  entries.set(definition.id, definition)
}

function resourceSegment(value: string): string {
  let segment = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  if (!/^[a-z]/.test(segment)) segment = `x-${segment}`
  if (!/^[a-z][a-z0-9._-]*$/.test(segment)) fail('INVALID_CONFIG', `Identity "${value}" cannot be represented as a stable permission resource.`)
  return segment
}

function validLabel(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length > 0 && Object.entries(value).every(([locale, label]) =>
      /^[A-Za-z0-9-]{2,35}$/.test(locale) && typeof label === 'string' && label.trim().length > 0)
}

function copyPermission(definition: PermissionDefinition): PermissionDefinition {
  const { label } = definition
  return { ...definition, label: typeof label === 'string' ? label : { ...label } }
}
