import { canReadLocalComputation, type LocalizationWorkspace, type Where } from '../../../content/contracts.js'
import type { CompiledField, CompiledModel } from "aonida/models/schema"
import type { TrustedActor } from 'aonida/contracts/actor'
import type { JsonValue } from 'aonida/models'
import type { MachineAccess } from './index.js'
import { authorizeRoleFieldWrite, fieldPermissionId, roleHasEveryFieldGrant } from './permissions.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function permissionSegment(value: string): string {
  let segment = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  if (!/^[a-z]/.test(segment)) segment = `x-${segment}`
  return segment
}

export function actorFieldPermissions(actor: TrustedActor | undefined, modelId: string, model: CompiledModel,
  schemaModels?: readonly CompiledModel[]): readonly string[] | undefined {
  if (actor?.type === 'user' && !actor.superAdmin) return roleFieldScope(model, schemaModels ?? [], actor.permissions)
  if (actor?.type !== 'machine' || actor.kind !== 'secret' || actor.access.fields === undefined) return undefined
  return secretFieldPermissions(modelId, model.fields, actor.access.fields.find(grant => grant.model === modelId)?.fields ?? [],
    schemaModels, actor.access.fields, actor.access.models)
}

export function secretFieldPermissions(modelId: string, fields: readonly CompiledField[], grants: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[],
  schemaModels?: readonly CompiledModel[], allGrants?: readonly { readonly model: string; readonly fields: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[] }[],
  modelScope?: '*' | readonly string[]): string[] {
  const byPath = new Map(grants.map(grant => [grant.path, grant]))
  const readable = (field: CompiledField): boolean => byPath.get(field.path)?.read === true &&
    (!field.fields || field.fields.every(readable)) && (!field.blocks || field.blocks.every(block => block.fields.every(readable)))
  const complete = fields.every(readable)
  const permissions: string[] = []
  const visit = (items: readonly CompiledField[], parent = '', blockId?: string) => {
    for (const field of items) {
      const path = parent ? `${parent}.${field.name}` : field.name
      const grant = byPath.get(field.path)
      const fieldPath = blockId ? `${blockId}.${path}` : path
      const dependenciesReadable = schemaModels && allGrants && modelScope
        ? canReadKeyComputation(modelId, field, schemaModels, allGrants, modelScope)
        : canReadLocalComputation(fields, field, dependency => dependency.split('.').every((_segment, index, parts) => byPath.get(parts.slice(0, index + 1).join('.'))?.read === true))
      const allowedSource = field.type !== 'slug' || !field.source || byPath.get(field.source)?.read === true
      if (grant?.read && dependenciesReadable && (!field.compute || complete) && allowedSource) permissions.push(`field.${permissionSegment(modelId)}.${permissionSegment(fieldPath)}:read`)
      if (grant?.write) permissions.push(`field.${permissionSegment(modelId)}.${permissionSegment(fieldPath)}:write`)
      visit(field.fields ?? [], path, blockId)
      for (const block of field.blocks ?? []) visit(block.fields, path, block.id)
    }
  }
  visit(fields)
  return permissions
}

function canReadKeyComputation(modelId: string, field: CompiledField, models: readonly CompiledModel[],
  grants: readonly { readonly model: string; readonly fields: readonly { readonly path: string; readonly read: boolean; readonly write: boolean }[] }[],
  modelScope: '*' | readonly string[]): boolean {
  const modelMap = new Map(models.map(model => [model.id, model]))
  const inScope = (id: string) => modelScope === '*' || modelScope.includes(id)
  const hasRead = (id: string, path: string) => {
    const grantMap = new Map((grants.find(item => item.model === id)?.fields ?? []).map(item => [item.path, item.read]))
    return path.split('.').every((_segment, index, parts) => grantMap.get(parts.slice(0, index + 1).join('.')) === true)
  }
  const fieldAt = (model: CompiledModel, path: string): CompiledField | undefined => {
    let candidates = model.fields
    let result: CompiledField | undefined
    for (const part of path.split('.')) {
      result = candidates.find(item => item.name === part)
      if (!result) return undefined
      candidates = result.fields ?? []
    }
    return result
  }
  const visitField = (model: CompiledModel, dependency: CompiledField, visiting: Set<string>): boolean => {
    const identity = `${model.id}.${dependency.path}`
    if (visiting.has(identity)) return true
    if (dependency.type !== 'computed' && dependency.type !== 'generated') return hasRead(model.id, dependency.path)
    if (!dependency.expression || !hasRead(model.id, dependency.path)) return false
    visiting.add(identity)
    const readable = visitExpression(model, dependency.expression as unknown as Record<string, unknown>, visiting)
    visiting.delete(identity)
    return readable
  }
  const visitExpression = (owner: CompiledModel, expression: Record<string, unknown>, visiting: Set<string>): boolean => {
    const operation = expression.op
    if (operation === 'literal') return true
    if (operation === 'field') {
      const path = expression.path
      const dependency = typeof path === 'string' ? fieldAt(owner, path) : undefined
      return Boolean(dependency && visitField(owner, dependency, visiting))
    }
    if (operation === 'lookup' || operation === 'aggregate') {
      const relationPath = expression.relation
      const relation = typeof relationPath === 'string' ? fieldAt(owner, relationPath) : undefined
      if (!relation || relation.type !== 'relationship' || !hasRead(owner.id, relation.path)) return false
      const target = relation.relationTo ? modelMap.get(relation.relationTo) : undefined
      if (!target || !inScope(target.id)) return false
      if (operation === 'lookup' || expression.field !== undefined) {
        const targetField = typeof expression.field === 'string' ? fieldAt(target, expression.field) : undefined
        if (!targetField || !visitField(target, targetField, visiting)) return false
      }
      return true
    }
    const children = Object.values(expression).flatMap(value =>
      Array.isArray(value) ? value.filter(isRecord) : isRecord(value) && typeof value.op === 'string' ? [value] : [])
    return children.every(child => visitExpression(owner, child, visiting))
  }
  const source = modelMap.get(modelId)
  return Boolean(source && visitField(source, field, new Set()))
}

export function allSecretFieldPermissions(models: readonly CompiledModel[], actor: { readonly access: MachineAccess }): string[] {
  const permissions: string[] = [...actor.access.permissions]
  for (const model of models) {
    if (actor.access.models !== '*' && !actor.access.models.includes(model.id)) continue
    permissions.push(`model.${permissionSegment(model.id)}:read`)
    const grant = actor.access.fields?.find(item => item.model === model.id)
    permissions.push(...secretFieldPermissions(model.id, model.fields, grant?.fields ?? [], models, actor.access.fields, actor.access.models))
  }
  return permissions
}

export function containsReadableRelationship(modelId: string, fields: readonly CompiledField[], grants: readonly string[]): boolean {
  const visit = (items: readonly CompiledField[], parent = '', blockId?: string): boolean => items.some(field => {
    const path = parent ? `${parent}.${field.name}` : field.name
    return field.type === 'relationship' && roleReadPermission(modelId, path, grants, blockId) ||
      visit(field.fields ?? [], path, blockId) || (field.blocks ?? []).some(block => visit(block.fields, path, block.id))
  })
  return visit(fields)
}

const roleScalarTypes = new Set(['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'identifier'])

export function isRoleSupportedField(field: CompiledField): boolean {
  if (roleScalarTypes.has(field.type) || ['richText', 'table', 'json'].includes(field.type)) return true
  if (field.type === 'polymorphicRelationship') return Boolean(field.targets?.length)
  if (field.type === 'userReference' && field.nativeUserDirectory) return true
  if (field.type === 'relationship' || field.type === 'assetUsage') return Boolean(field.relationTo)
  if (field.type === 'group' || field.type === 'array') return (field.fields ?? []).every(isRoleSupportedField)
  if (field.type === 'blocks') return (field.blocks ?? []).every(block => block.fields.every(isRoleSupportedField))
  return false
}

export function nativeUserReferencePermission(fields: readonly CompiledField[], requestedPath: string,
  permissionPath = '', block?: string): { path: string; block?: string } | undefined {
  for (const field of fields) {
    const path = permissionPath ? `${permissionPath}.${field.name}` : field.name
    if (field.type === 'userReference' && field.nativeUserDirectory && field.path === requestedPath) {
      return { path, ...(block ? { block } : {}) }
    }
    if (field.type === 'group' || field.type === 'array') {
      const nested = nativeUserReferencePermission(field.fields ?? [], requestedPath, path, block)
      if (nested) return nested
    }
    if (field.type === 'blocks') for (const definition of field.blocks ?? []) {
      const nested = nativeUserReferencePermission(definition.fields, requestedPath, path, definition.id)
      if (nested) return nested
    }
  }
  return undefined
}

export function roleCanReadRelationshipTargets(fields: readonly CompiledField[], models: readonly CompiledModel[], grants: readonly string[]): boolean {
  const targets = new Set<string>()
  const collect = (field: CompiledField) => {
    if ((field.type === 'relationship' || field.type === 'assetUsage') && field.relationTo) targets.add(field.relationTo)
    if (field.type === 'polymorphicRelationship') for (const id of field.targets ?? []) targets.add(id)
    if (field.type === 'richText' && field.richTextFeatures?.includes('media'))
      for (const model of models) if (model.upload) targets.add(model.id)
    for (const child of field.fields ?? []) collect(child)
    for (const block of field.blocks ?? []) for (const child of block.fields) collect(child)
  }
  fields.forEach(collect)
  return [...targets].every(id => {
    const target = models.find(candidate => candidate.id === id)
    const segment = permissionSegment(id)
    const modelRead = target?.upload
      ? grants.includes('media:read') && grants.includes(`model.${segment}:read`)
      : grants.includes('documents:read') || grants.includes(`model.${segment}:read`)
    return Boolean(target && !target.singleton && target.access?.read === undefined && target.fields.every(isRoleSupportedField) && modelRead &&
      roleHasEveryFieldGrant(id, target.fields, grants, 'read'))
  })
}

export function roleReadableFields(modelId: string, fields: readonly CompiledField[], grants: readonly string[]): string[] {
  return fields.filter(field => hasAnyRoleRead(modelId, field, grants)).map(field => field.name)
}

export function roleReadPermission(modelId: string, path: string, grants: readonly string[], blockId?: string): boolean {
  const fieldPath = blockId ? `${blockId}.${path}` : path
  const permission = `field.${permissionSegment(modelId)}.${permissionSegment(fieldPath)}:read`
  return grants.includes(permission)
}

function hasAnyRoleRead(modelId: string, field: CompiledField, grants: readonly string[], path = field.name, blockId?: string): boolean {
  if (!roleReadPermission(modelId, path, grants, blockId)) return false
  if (field.type === 'group' || field.type === 'array') {
    return (field.fields ?? []).some(child => hasAnyRoleRead(modelId, child, grants, `${path}.${child.name}`, blockId))
  }
  if (field.type === 'blocks') {
    return (field.blocks ?? []).some(block => block.fields.some(child => hasAnyRoleRead(modelId, child, grants, `${path}.${child.name}`, block.id)))
  }
  return true
}

export function isRoleQueryablePath(modelId: string, fields: readonly CompiledField[], path: string, grants: readonly string[]): boolean {
  const segments = path.split('.')
  let candidates = fields
  let prefix = ''
  for (const [index, segment] of segments.entries()) {
    const field = candidates.find(candidate => candidate.name === segment)
    if (!field) return false
    prefix = prefix ? `${prefix}.${segment}` : segment
    if (!roleReadPermission(modelId, prefix, grants)) return false
    if (index === segments.length - 1) return roleScalarTypes.has(field.type)
    if (field.type !== 'group') return false
    candidates = field.fields ?? []
  }
  return false
}

export function isDocumentSortAllowed(model: CompiledModel, sort: string, grants: readonly string[]): boolean {
  const path = sort.replace(/^-/, '').replace(/:nulls-(first|last)$/, '')
  return ['id', 'createdAt', 'updatedAt'].includes(path) || isRoleQueryablePath(model.id, model.fields, path, grants)
}

export function forbiddenDocumentWriteField(model: CompiledModel, data: Readonly<Record<string, unknown>>,
  grants: readonly string[], localized?: boolean): string | undefined {
  for (const [name, value] of Object.entries(data)) {
    const field = model.fields.find(candidate => candidate.name === name)
    if (!field ||
        !authorizeRoleFieldWrite(model.id, field, value, grants, field.name, undefined, localized)) return name
  }
}

export function* whereFieldNames(where: Where): Generator<string> {
  for (const [key, value] of Object.entries(where)) {
    if ((key === 'and' || key === 'or') && Array.isArray(value)) {
      for (const child of value) if (isRecord(child)) yield* whereFieldNames(child as Where)
    } else yield key
  }
}

// A partial workspace cannot report completeness, drift or validation for hidden fields.
export function projectRoleWorkspace(model: CompiledModel, workspace: LocalizationWorkspace, grants: readonly string[]): LocalizationWorkspace {
  const project = (data: LocalizationWorkspace['shared']) => data && projectRoleDocument(model.id, data, model.fields, grants)
  return {
    id: workspace.id, ...(workspace.version !== undefined ? { version: workspace.version } : {}),
    shared: project(workspace.shared), hasSharedChanges: false,
    locales: workspace.locales.map(({ locale, values, published }) => {
      const visible = project(values)
      return { locale, values: visible, published, started: Boolean(visible && Object.keys(visible).length),
        status: !visible ? 'missing' : published ? 'published' : 'draft', required: 0, complete: 0, issues: [] }
    }),
  }
}

export function projectRoleDocument<T extends Readonly<Record<string, JsonValue>>>(modelId: string, document: T, fields: readonly CompiledField[], grants: readonly string[]): T {
  const projection = Object.create(null) as Record<string, JsonValue>
  for (const key of ['id', 'createdAt', 'updatedAt', 'locale', 'localeId', 'version', 'status']) {
    const value = document[key]
    if (value !== undefined) projection[key] = value
  }
  for (const field of fields) {
    const value = document[field.name]
    if (value === undefined) continue
    const projected = projectRoleField(field, value, grants, field.name, undefined, modelId)
    if (projected !== undefined) projection[field.name] = projected
  }
  return projection as T
}

function projectRoleField(field: CompiledField, value: unknown, grants: readonly string[], path: string, blockId: string | undefined, modelId: string): JsonValue | undefined {
  if (!roleReadPermission(modelId, path, grants, blockId)) return undefined
  if (field.type === 'group') {
    if (!isRecord(value)) return undefined
    const nested = Object.create(null) as Record<string, JsonValue>
    for (const child of field.fields ?? []) {
      const childValue = value[child.name]
      if (childValue === undefined) continue
      const projected = projectRoleField(child, childValue, grants, `${path}.${child.name}`, blockId, modelId)
      if (projected !== undefined) nested[child.name] = projected
    }
    return Object.keys(nested).length ? nested : undefined
  }
  if (field.type === 'array') {
    if (!Array.isArray(value)) return undefined
    return value.flatMap(item => {
      if (!isRecord(item)) return []
      const row = Object.create(null) as Record<string, JsonValue>
      if (typeof item.id === 'string') row.id = item.id
      for (const child of field.fields ?? []) {
        const childValue = item[child.name]
        if (childValue === undefined) continue
        const projected = projectRoleField(child, childValue, grants, `${path}.${child.name}`, blockId, modelId)
        if (projected !== undefined) row[child.name] = projected
      }
      return Object.keys(row).length ? [row] : []
    })
  }
  if (field.type === 'blocks') {
    if (!Array.isArray(value)) return undefined
    return value.flatMap(item => {
      if (!isRecord(item) || typeof item.type !== 'string') return []
      const block = field.blocks?.find(candidate => candidate.id === item.type)
      if (!block) return []
      const instance = Object.create(null) as Record<string, JsonValue>
      if (typeof item.id === 'string') instance.id = item.id
      instance.type = item.type
      let included = false
      for (const child of block.fields) {
        const childValue = item[child.name]
        if (childValue === undefined) continue
        const projected = projectRoleField(child, childValue, grants, `${path}.${child.name}`, block.id, modelId)
        if (projected !== undefined) { instance[child.name] = projected; included = true }
      }
      return included ? [instance] : []
    })
  }
  return value as JsonValue
}

/** A release and a scheduled publication affect the complete stored perspective. */
export function canManagePublication(model: CompiledModel, models: readonly CompiledModel[], grants: readonly string[]): boolean {
  return grants.includes('documents:read') && grants.includes(`model.${permissionSegment(model.id)}:read`) &&
    model.fields.every(isRoleSupportedField) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'read') &&
    roleHasEveryFieldGrant(model.id, model.fields, grants, 'write') &&
    roleCanReadRelationshipTargets(model.fields, models, grants)
}

/** Remove the containing field's grants when its value would expose an inaccessible target. */
export function roleFieldScope(model: CompiledModel, models: readonly CompiledModel[], grants: readonly string[]): readonly string[] {
  const hidden = new Set<string>()
  for (const field of model.fields) {
    if (isRoleSupportedField(field) && roleCanReadRelationshipTargets([field], models, grants)) continue
    hidden.add(fieldPermissionId(model.id, field.name, 'read'))
    hidden.add(fieldPermissionId(model.id, field.name, 'write'))
  }
  // A persisted result may reflect a different branch at its last write. Never
  // infer its provenance by re-running today's callback on a partial projection.
  const complete = !hidden.size && roleHasEveryFieldGrant(model.id, model.fields, grants, 'read')
  const derived = (field: CompiledField): boolean => !!field.compute ||
    !!field.fields?.some(derived) || !!field.blocks?.some(block => block.fields.some(derived))
  for (const field of model.fields) {
    const source = field.source && fieldPermissionId(model.id, field.source, 'read')
    if ((!complete && derived(field)) || (source && (!grants.includes(source) || hidden.has(source)))) {
      hidden.add(fieldPermissionId(model.id, field.name, 'read'))
      hidden.add(fieldPermissionId(model.id, field.name, 'write'))
    }
  }
  return hidden.size ? grants.filter(grant => !hidden.has(grant)) : grants
}

export function canReadOrganizerScope(model: CompiledModel, models: readonly CompiledModel[], grants: readonly string[], scopedHierarchy = false): boolean {
  return (scopedHierarchy || model.access?.read === undefined) && grants.includes('documents:read') &&
    grants.includes(`model.${permissionSegment(model.id)}:read`) && (!model.upload || grants.includes('media:read')) &&
    model.fields.every(isRoleSupportedField) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'read') &&
    roleCanReadRelationshipTargets(model.fields, models, grants)
}

/** Moving a record can change paths or ranks throughout the scope. */
export function canOrganize(model: CompiledModel, models: readonly CompiledModel[], grants: readonly string[], write: boolean,
  kind: 'hierarchy' | 'ordering' = model.hierarchy ? 'hierarchy' : 'ordering'): boolean {
  const hierarchy = kind === 'hierarchy'
  return Boolean(hierarchy ? model.hierarchy : model.orderable) && canReadOrganizerScope(model, models, grants, hierarchy) &&
    (!write || (hierarchy || model.access?.update === undefined) && grants.includes('documents:write') &&
      grants.includes(`model.${permissionSegment(model.id)}:update`) && roleHasEveryFieldGrant(model.id, model.fields, grants, 'write'))
}
