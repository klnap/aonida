import { fail } from './errors.js'
import type { Field, Module, Model, PermissionDefinition } from './types.js'

/** Core capabilities are stable public identities; adding one never grants it to an existing role or credential. */
export const corePermissions: readonly PermissionDefinition[] = [
  { id: 'schema:read', resource: 'schema', action: 'read', label: 'Read schema', group: 'system' },
  { id: 'documents:read', resource: 'documents', action: 'read', label: 'Read content', group: 'content' },
  { id: 'documents:write', resource: 'documents', action: 'write', label: 'Edit content', group: 'content' },
  { id: 'documents:delete', resource: 'documents', action: 'delete', label: 'Delete content', group: 'content' },
  { id: 'publication:publish', resource: 'publication', action: 'publish', label: 'Publish content', group: 'content' },
  { id: 'publication:unpublish', resource: 'publication', action: 'unpublish', label: 'Unpublish content', group: 'content' },
  { id: 'revisions:read', resource: 'revisions', action: 'read', label: 'Read revision history', group: 'content' },
  { id: 'revisions:restore', resource: 'revisions', action: 'restore', label: 'Restore revisions', group: 'content' },
  { id: 'references:read', resource: 'references', action: 'read', label: 'Read references', group: 'content' },
  { id: 'trash:read', resource: 'trash', action: 'read', label: 'Read trash', group: 'content' },
  { id: 'trash:write', resource: 'trash', action: 'write', label: 'Manage trash', group: 'content' },
  { id: 'media:read', resource: 'media', action: 'read', label: 'Read media', group: 'media' },
  { id: 'media:write', resource: 'media', action: 'write', label: 'Manage media', group: 'media' },
  { id: 'media:delete', resource: 'media', action: 'delete', label: 'Delete media', group: 'media' },
  { id: 'translation:generate', resource: 'translation', action: 'generate', label: 'Generate translations', group: 'content' },
  { id: 'configuration:read', resource: 'configuration', action: 'read', label: 'Read configuration', group: 'system' },
  { id: 'configuration:write', resource: 'configuration', action: 'write', label: 'Manage configuration', group: 'system', protected: true },
]

/**
 * One immutable, runtime-local registry used by authorization integrations and capability projections.
 * The registry describes possible capabilities; persistence and role assignment decide who has them.
 */
export class PermissionRegistry {
  readonly #byId: ReadonlyMap<string, PermissionDefinition>

  constructor(modules: readonly Module[] = [], models: readonly Model[] = []) {
    const entries = new Map<string, PermissionDefinition>()
    for (const definition of corePermissions) entries.set(definition.id, definition)
    for (const model of models) {
      addGenerated(entries, modelPermission(model.id, 'read', 'Read'), 'core')
      addGenerated(entries, modelPermission(model.id, 'create', 'Create'), 'core')
      addGenerated(entries, modelPermission(model.id, 'update', 'Update'), 'core')
      addGenerated(entries, modelPermission(model.id, 'delete', 'Delete'), 'core')
      if (model.publishing) {
        addGenerated(entries, modelPermission(model.id, 'publish', 'Publish'), 'core')
        addGenerated(entries, modelPermission(model.id, 'unpublish', 'Unpublish'), 'core')
      }
      for (const field of model.fields) addFieldPermissions(entries, model.id, field, field.name)
    }
    for (const module of modules) for (const definition of module.permissions ?? []) {
      validatePermission(definition, module.id)
      if (entries.has(definition.id)) fail('INVALID_CONFIG', `Permission "${definition.id}" from module "${module.id}" is already registered.`)
      entries.set(definition.id, { ...definition })
    }
    this.#byId = entries
  }

  has(id: string): boolean { return this.#byId.has(id) }
  get(id: string): PermissionDefinition | undefined {
    const definition = this.#byId.get(id)
    return definition ? { ...definition } : undefined
  }
  all(): readonly PermissionDefinition[] { return [...this.#byId.values()].map(definition => ({ ...definition })) }
  forResource(resource: string): readonly PermissionDefinition[] {
    return this.all().filter(definition => definition.resource === resource)
  }
}

function validatePermission(definition: PermissionDefinition, moduleId: string): void {
  if (!definition || typeof definition !== 'object' ||
    !/^[a-z][a-z0-9._-]*$/.test(definition.resource) ||
    !/^[a-z][a-z0-9-]*$/.test(definition.action) ||
    definition.id !== `${definition.resource}:${definition.action}` ||
    !/^[a-z][a-z0-9._-]*$/.test(definition.group) ||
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
