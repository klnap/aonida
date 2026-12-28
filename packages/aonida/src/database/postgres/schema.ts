import { measurementKey } from '../../models/measurement.js'
import { OperationError } from "../../errors.js"
import type { CompiledField, CompiledModel, CompiledSchema } from 'aonida/database'

export type PhysicalDataType = 'bytea' | 'text' | 'doublePrecision' | 'numeric' | 'boolean' | 'date' | 'timestamp' | 'jsonb' | 'smallint' | 'integer'

export interface PhysicalColumn {
  readonly encrypted?: true
  readonly lookup?: true
  readonly indexed?: true
  readonly measurementBase?: import('../../models/measurement.js').MeasurementConfig
  readonly name: string
  readonly fieldPath?: readonly string[]
  /** Keep missing keys distinct from JSON null in draft snapshots. */
  readonly preservePresence?: true
  readonly dataType: PhysicalDataType
  readonly precision?: number
  readonly scale?: number
  readonly unique: boolean
  readonly defaultValue?: import('aonida/internal').DatabaseValue
  readonly relationTo?: string
}

export interface PhysicalIndex {
  readonly name: string
  readonly properties: readonly string[]
  readonly unique: boolean
  readonly where?: string
}

export interface PhysicalTable {
  readonly indexes?: readonly PhysicalIndex[]
  readonly status?: 'draft' | 'published'
  readonly name: string
  readonly model: string
  readonly kind: 'document' | 'localized' | 'relation'
  readonly columns: readonly PhysicalColumn[]
}

export interface PhysicalRelation {
  readonly path: readonly string[]
  readonly name: string
  readonly sourceModel: string
  readonly sourceTable: string
  readonly targetModel: string
  readonly field: CompiledField
}

export interface PostgresModelSchema {
  readonly protection?: import('../../encryption.js').Protection
  readonly model: CompiledModel
  readonly document: PhysicalTable
  readonly localized?: PhysicalTable
  readonly revisionTable?: string
  readonly relations: readonly PhysicalRelation[]
}

export interface PostgresSchema {
  readonly redirects?: true
  readonly models: readonly PostgresModelSchema[]
}

export function compilePostgresSchema(schema: CompiledSchema, options: { readonly includeRetainedModels?: boolean } = {}): PostgresSchema {
  const logicalModels = options.includeRetainedModels && schema.retainedModels?.length
    ? [...schema.models.filter(model => !schema.retainedModels!.some(retained => retained.id === model.id)), ...schema.retainedModels]
    : schema.models
  const tableNames = new Set<string>(['editorial_comment_threads', 'editorial_comments', 'cms_editor_presence', 'content_trash', 'tbd_search', 'cms_hierarchy_settings', 'cms_hierarchy_nodes', 'cms_ordering_rankings', 'cms_ordering_positions', 'cms_ordering_scope_versions', 'cms_ordering_sources', 'cms_notifications', 'cms_notification_preferences'])
  if (schema.redirects) { tableNames.add('cms_redirect_scope'); tableNames.add('cms_redirect_rule') }
  for (const table of ['media', 'media_reference', 'media_references', 'media_objects', 'media_renditions', 'media_source_versions', 'media_index_state',
    'operation_receipts', 'operation_logs', 'query_playground_installation', 'query_playground_library', 'edit_evidence', 'field_leases',
    'workflow_run', 'workflow_signal', 'content_reference_index', 'content_reference_index_state',
    'content_outbox_event', 'content_outbox_delivery', 'account', 'apikey', 'jwks', 'layout_preference', 'mcp_grant',
    'rate_limit', 'session', 'user', 'verification']) tableNames.add(table)
  const base = logicalModels.map(model => {
    if (model.tableName !== undefined && (typeof model.tableName !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(model.tableName)))
      throw new OperationError('PHYSICAL_NAME_COLLISION', 'Use a lowercase PostgreSQL tableName of at most 63 bytes for ' + model.id)
    const tableName = model.tableName ?? physicalIdentifier(model.id)
    const localeName = model.localization === 'none' ? undefined : physicalIdentifier(`${tableName}_locales`)
    reserveTable(tableNames, tableName, model.id)
    if (localeName) reserveTable(tableNames, localeName, model.id)
    const document = makeTable(model, tableName, 'document')
    const localized = localeName ? makeTable(model, localeName, 'localized') : undefined
    const revisionTable = model.publishing || model.lifecycle.revisions ? physicalIdentifier(`${tableName}_revisions`) : undefined
    if (revisionTable) reserveTable(tableNames, revisionTable, `${model.id} revisions`)
    return { model, document, ...(localized ? { localized } : {}), ...(revisionTable ? { revisionTable } : {}) }
  })
  const models = base.map(entry => {
    const relations: PhysicalRelation[] = []
    for (const field of collectRelations(entry.model.fields)) {
      if (field.type !== 'relationship' || !field.hasMany) continue
      const sourceTable = field.localized ? entry.localized?.name : entry.document.name
      if (!sourceTable) throw new OperationError('UNSUPPORTED_FIELD_STORAGE', `Localized relationship "${entry.model.id}.${field.path}" has no locale table.`)
      const name = physicalIdentifier(`${sourceTable}_${field.path.replaceAll('.', '_').replaceAll('[]', '')}_relations`)
      reserveTable(tableNames, name, `${entry.model.id}.${field.path}`)
      relations.push({ path: field.path.split('.'), name, sourceModel: entry.model.id, sourceTable, targetModel: field.relationTo!, field })
    }
    return { ...entry, relations }
  })
  return { models, ...(schema.redirects && !schema.owners?.some(item => item.owner === 'module:redirects') ? { redirects: true as const } : {}) }
}

function makeTable(model: CompiledModel, name: string, kind: 'document' | 'localized'): PhysicalTable {
  const columns: PhysicalColumn[] = [{ name: 'id', dataType: 'text', unique: false }]
  if (kind === 'document') columns.push({ name: 'version', dataType: 'integer', unique: false, defaultValue: 1 })
  if (model.publishing) columns.push({ name: 'published_at', dataType: 'timestamp', unique: false })
  if (model.singleton && kind === 'document') columns.push({ name: 'singleton_key', dataType: 'smallint', unique: true, defaultValue: 1 })
  if (kind === 'localized') {
    columns.push({ name: 'parent_id', dataType: 'text', unique: false, relationTo: model.id })
    columns.push({ name: 'locale', dataType: 'text', unique: false })
  }
  const names = new Set(columns.map(column => column.name))
  for (const field of model.fields) addFieldColumns(field, kind, [], columns, names, model.id)
  for (const column of columns) if (column.lookup) {
    if (!model.indexKeyId) throw new OperationError('INVALID_CONFIG', 'Compile indexed encryption with an application key.')
    const name = physicalIdentifier(column.name + '_' + model.indexKeyId)
    if (names.has(name)) throw new OperationError('PHYSICAL_NAME_COLLISION', 'Duplicate exact index column.')
    names.add(name)
    Object.assign(column, { name })
  }
  columns.push({ name: 'created_at', dataType: 'timestamp', unique: false })
  columns.push({ name: 'updated_at', dataType: 'timestamp', unique: false })
  const indexes = (model.indexes ?? []).filter(index => index.localized === (kind === 'localized')).map(index => {
    function columnName(path: string) {
      if (path === 'createdAt' || path === 'updatedAt') return physicalIdentifier(path)
      const column = columns.find(item => item.fieldPath?.join('.') === path)
      if (!column) throw new OperationError('UNSUPPORTED_FIELD_STORAGE', 'Index requires a scalar column on the same table.')
      return columns.find(item => item.lookup && item.fieldPath?.join('.') === path)?.name ?? column.name
    }
    const properties = index.fields.map(columnName)
    if (index.localized) properties.unshift('locale')
    const predicate = index.where && columnName(index.where.field)
    const parts = properties.map(key => key.length + '_' + key)
    if (predicate) parts.push(index.where?.exists ? 'present' : 'absent', predicate)
    return {
      name: constraintName(index.unique ? 'uqf' : 'ixf', name, ...parts), properties, unique: Boolean(index.unique),
      ...(predicate ? { where: '"' + predicate + '" IS ' + (index.where?.exists ? 'NOT ' : '') + 'NULL' } : {}),
    }
  })
  return { name, model: model.id, kind, columns, ...(indexes.length ? { indexes } : {}), ...(model.publishing ? { status: 'published' as const } : {}) }
}

function addFieldColumns(field: CompiledField, kind: 'document' | 'localized', parentPath: readonly string[], columns: PhysicalColumn[], names: Set<string>, modelId: string, inheritedDefault?: Readonly<Record<string, import('aonida/internal').DatabaseValue>>): void {
  const path = [...parentPath, field.name]
  if (field.type === 'group') {
    const defaults = isRecord(field.defaultValue) ? field.defaultValue : inheritedDefault
    for (const child of field.fields ?? []) addFieldColumns(child, kind, path, columns, names, modelId, defaults)
    return
  }
  if (field.type === 'computed') return
  if (field.localized !== (kind === 'localized')) return
  if (field.type === 'array' || field.type === 'blocks') assertUniformLocalization(field, field.localized, modelId)
  if (field.type === 'relationship' && field.hasMany) return
  const physicalPath = path.map(physicalIdentifier)
  const columnName = physicalIdentifier(physicalPath.join('_'))
  if (names.has(columnName)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Fields in model "${modelId}" map to duplicate column "${columnName}".`)
  names.add(columnName)
  const type = field.type === 'relationship' ? 'text' : physicalDataType(field, modelId)
  const preservePresence = field.nullable !== undefined || !field.required && typeof field.validate === 'object'
  const initial = field.defaultValue !== undefined ? field.defaultValue : inheritedDefault?.[field.name]
  if (field.encrypted) {
    const add = (suffix: string, lookup: boolean) => {
      const name = physicalIdentifier(columnName + suffix)
      if (names.has(name)) throw new OperationError('PHYSICAL_NAME_COLLISION', 'Duplicate encrypted column.')
      names.add(name)
      columns.push({ name, fieldPath: path, dataType: 'bytea', unique: lookup && field.unique,
        ...(preservePresence && { preservePresence: true }),
        ...(lookup ? { lookup: true as const } : { encrypted: true as const }),
        ...(field.exact && { indexed: true as const }) })
    }
    add('_sealed', false)
    if (field.exact) add('_exact', true)
    return
  }
  if (field.measurement) {
    const base = physicalIdentifier(columnName + '_base')
    if (names.has(base)) throw new OperationError('PHYSICAL_NAME_COLLISION', 'Duplicate measurement base column.')
    names.add(base)
    columns.push({ name: base, fieldPath: path, dataType: 'numeric', precision: 180, scale: 0,
      measurementBase: field.measurement, unique: field.unique,
      ...(initial != null && { defaultValue: measurementKey(initial, field.measurement) }) })
  }
  columns.push({
    name: columnName,
    fieldPath: path,
    ...(preservePresence && { preservePresence: true }),
    dataType: type,
    ...(field.dataType === 'bigInteger' || field.dataType === 'decimal' ? { precision: field.precision ?? (field.dataType === 'bigInteger' ? 1000 : 38), scale: field.dataType === 'bigInteger' ? 0 : field.scale ?? 18 } : {}),
    unique: !field.measurement && field.unique,
    ...(initial !== undefined && { defaultValue: initial }),
    ...(field.type === 'relationship' ? { relationTo: field.relationTo } : {}),
  })
}

function physicalDataType(field: CompiledField, modelId: string): PhysicalDataType {
  switch (field.dataType) {
    case 'string': return 'text'
    case 'number': return 'doublePrecision'
    case 'bigInteger': return 'numeric'
    case 'decimal': return 'numeric'
    case 'boolean': return 'boolean'
    case 'date': return 'date'
    case 'datetime': return 'timestamp'
    case 'json': case 'richText': case 'array': case 'blocks': return 'jsonb'
    case 'group': case 'relationship': break
  }
  throw new OperationError('UNSUPPORTED_FIELD_STORAGE', `PostgreSQL cannot map ${modelId}.${field.path} (${field.type}) to a scalar column.`)
}

function assertUniformLocalization(field: CompiledField, localized: boolean, modelId: string): void {
  const children = [...(field.fields ?? []), ...(field.blocks?.flatMap(block => block.fields) ?? [])]
  for (const child of children) {
    if (child.localized !== localized) throw new OperationError('UNSUPPORTED_FIELD_STORAGE', `PostgreSQL cannot persist mixed localization inside ${field.type} field "${modelId}.${field.path}"; child "${child.path}" must use the same localization setting.`)
    if (child.fields || child.blocks) assertUniformLocalization(child, localized, modelId)
  }
}

function collectRelations(fields: readonly CompiledField[]): CompiledField[] {
  return fields.flatMap(field => field.type === 'relationship' ? [field]
    : field.type === 'group' ? collectRelations(field.fields ?? []) : [])
}

function isRecord(value: unknown): value is Readonly<Record<string, import('aonida/internal').DatabaseValue>> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

export function physicalIdentifier(value: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(value)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Identifier "${value}" must begin with a letter and contain only letters, numbers, underscores, or hyphens.`)
  const normalized = value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('-', '_').toLowerCase()
  return normalized.length <= 63 ? normalized : `${normalized.slice(0, 54)}_${hash(normalized)}`
}

function reserveTable(tables: Set<string>, name: string, model: string): void {
  if (/^(?:aonida_|cms_|mikro_orm_migrations|pg_|tbd_search)/.test(name) || tables.has(name)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Model or relation "${model}" maps to a table name already generated: "${name}".`)
  tables.add(name)
}

export function constraintName(...parts: string[]): string {
  const fullName = parts.join('_')
  return fullName.length <= 63 ? fullName : `${fullName.slice(0, 54)}_${hash(fullName)}`
}

function hash(value: string): string {
  let state = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) state = Math.imul(state ^ value.charCodeAt(index), 0x01000193)
  return (state >>> 0).toString(16).padStart(8, '0')
}
