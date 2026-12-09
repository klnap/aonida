import { OperationError } from '@aonida/backend'
import type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from '@aonida/backend/database'

export type PhysicalDataType = 'text' | 'doublePrecision' | 'numeric' | 'boolean' | 'date' | 'timestamp' | 'jsonb' | 'smallint' | 'integer'

export interface PhysicalColumn {
  readonly name: string
  readonly fieldPath?: readonly string[]
  readonly dataType: PhysicalDataType
  readonly precision?: number
  readonly scale?: number
  readonly unique: boolean
  readonly defaultValue?: import('@aonida/backend').DatabaseValue
  readonly relationTo?: string
}

export interface PhysicalTable {
  readonly name: string
  readonly model: string
  readonly kind: 'document' | 'localized' | 'relation'
  readonly columns: readonly PhysicalColumn[]
}

export interface PhysicalRelation {
  readonly path: readonly string[]
  readonly name: string
  readonly publishedName?: string
  readonly sourceModel: string
  readonly sourceTable: string
  readonly publishedSourceTable?: string
  readonly targetModel: string
  readonly field: CompiledField
}

export interface PostgresModelSchema {
  readonly model: CompiledModel
  readonly document: PhysicalTable
  readonly localized?: PhysicalTable
  readonly publishedDocument?: PhysicalTable
  readonly publishedLocalized?: PhysicalTable
  readonly revisionTable?: string
  readonly relations: readonly PhysicalRelation[]
}

export interface PostgresSchema {
  readonly redirects?: true
  readonly models: readonly PostgresModelSchema[]
}

export function compilePostgresSchema(schema: CompiledSchema): PostgresSchema {
  const tableNames = new Set<string>(['editorial_comment_threads', 'editorial_comments', 'content_trash', 'tbd_search', 'cms_hierarchy_settings', 'cms_hierarchy_nodes', 'cms_ordering_rankings', 'cms_ordering_positions', 'cms_ordering_scope_versions', 'cms_ordering_sources', 'cms_notifications', 'cms_notification_preferences'])
  if (schema.redirects) { tableNames.add('cms_redirect_scope'); tableNames.add('cms_redirect_rule') }
  if (schema.models.some(model => model.upload)) {
    for (const table of ['media_references', 'media_objects', 'media_renditions', 'media_index_state']) tableNames.add(table)
  }
  const base = schema.models.map(model => {
    const tableName = physicalIdentifier(model.id)
    const localeName = model.localization === 'none' ? undefined : physicalIdentifier(`${tableName}_locales`)
    reserveTable(tableNames, tableName, model.id)
    if (localeName) reserveTable(tableNames, localeName, model.id)
    const document = makeTable(model, tableName, 'document')
    const localized = localeName ? makeTable(model, localeName, 'localized') : undefined
    const publishedDocumentName = model.publishing ? physicalIdentifier(`${tableName}_published`) : undefined
    const publishedLocaleName = model.publishing && localeName ? physicalIdentifier(`${localeName}_published`) : undefined
    if (publishedDocumentName) reserveTable(tableNames, publishedDocumentName, `${model.id} published state`)
    if (publishedLocaleName) reserveTable(tableNames, publishedLocaleName, `${model.id} published locales`)
    const revisionTable = model.publishing ? physicalIdentifier(`${tableName}_revisions`) : undefined
    if (revisionTable) reserveTable(tableNames, revisionTable, `${model.id} revisions`)
    const publishedDocument = publishedDocumentName ? makeTable(model, publishedDocumentName, 'document') : undefined
    const publishedLocalized = publishedLocaleName ? makeTable(model, publishedLocaleName, 'localized') : undefined
    return { model, document, ...(localized ? { localized } : {}), ...(publishedDocument ? { publishedDocument } : {}), ...(publishedLocalized ? { publishedLocalized } : {}), ...(revisionTable ? { revisionTable } : {}) }
  })
  const byModel = new Map(base.map(entry => [entry.model.id, entry]))
  const models = base.map(entry => {
    const relations: PhysicalRelation[] = []
    for (const field of collectRelations(entry.model.fields)) {
      if (field.type !== 'relationship' || !field.hasMany) continue
      const sourceTable = field.localized ? entry.localized?.name : entry.document.name
      if (!sourceTable) throw new OperationError('UNSUPPORTED_FIELD_STORAGE', `Localized relationship "${entry.model.id}.${field.path}" has no locale table.`)
      const name = physicalIdentifier(`${sourceTable}_${field.path.replaceAll('.', '_').replaceAll('[]', '')}_relations`)
      reserveTable(tableNames, name, `${entry.model.id}.${field.path}`)
      const publishedSourceTable = field.localized ? entry.publishedLocalized?.name : entry.publishedDocument?.name
      const publishedName = entry.model.publishing && publishedSourceTable
        ? physicalIdentifier(`${publishedSourceTable}_${field.path.replaceAll('.', '_').replaceAll('[]', '')}_relations`)
        : undefined
      if (publishedName) reserveTable(tableNames, publishedName, `${entry.model.id}.${field.path} published relation`)
      if (!byModel.has(field.relationTo ?? '')) throw new OperationError('INVALID_FIELD', `Relationship "${entry.model.id}.${field.path}" targets missing model "${field.relationTo}".`)
      relations.push({ path: field.path.split('.'), name, ...(publishedName ? { publishedName } : {}), sourceModel: entry.model.id, sourceTable, ...(publishedSourceTable ? { publishedSourceTable } : {}), targetModel: field.relationTo!, field })
    }
    return { ...entry, relations }
  })
  for (const entry of models) for (const table of [entry.document, ...(entry.localized ? [entry.localized] : [])]) {
    for (const column of table.columns) if (column.relationTo && !byModel.has(column.relationTo)) {
      throw new OperationError('INVALID_FIELD', `Relationship "${entry.model.id}.${column.fieldPath?.join('.')}" targets missing model "${column.relationTo}".`)
    }
  }
  return { models, ...(schema.redirects ? { redirects: true as const } : {}) }
}

function makeTable(model: CompiledModel, name: string, kind: 'document' | 'localized'): PhysicalTable {
  const columns: PhysicalColumn[] = [{ name: 'id', dataType: 'text', unique: false }]
  if (model.publishing && kind === 'document') columns.push({ name: 'version', dataType: 'integer', unique: false, defaultValue: 1 })
  if (model.publishing) columns.push({ name: 'published_at', dataType: 'timestamp', unique: false })
  if (model.singleton && kind === 'document') columns.push({ name: 'singleton_key', dataType: 'smallint', unique: true, defaultValue: 1 })
  if (kind === 'localized') {
    columns.push({ name: 'parent_id', dataType: 'text', unique: false, relationTo: model.id })
    columns.push({ name: 'locale', dataType: 'text', unique: false })
  }
  const names = new Set(columns.map(column => column.name))
  for (const field of model.fields) addFieldColumns(field, kind, [], columns, names, model.id)
  columns.push({ name: 'created_at', dataType: 'timestamp', unique: false })
  columns.push({ name: 'updated_at', dataType: 'timestamp', unique: false })
  return { name, model: model.id, kind, columns }
}

function addFieldColumns(field: CompiledField, kind: 'document' | 'localized', parentPath: readonly string[], columns: PhysicalColumn[], names: Set<string>, modelId: string, inheritedDefault?: Readonly<Record<string, import('@aonida/backend').DatabaseValue>>): void {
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
  columns.push({
    name: columnName,
    fieldPath: path,
    dataType: type,
    ...(field.dataType === 'bigInteger' || field.dataType === 'decimal' ? { precision: field.precision ?? (field.dataType === 'bigInteger' ? 1000 : 38), scale: field.dataType === 'bigInteger' ? 0 : field.scale ?? 18 } : {}),
    unique: field.unique,
    ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : inheritedDefault && field.name in inheritedDefault ? { defaultValue: inheritedDefault[field.name] } : {}),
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

function collectRelations(fields: readonly CompiledField[], nestedInJson = false): CompiledField[] {
  return fields.flatMap(field => {
    if (field.type === 'array' || field.type === 'blocks') {
      const nested = [...(field.fields ?? []), ...(field.blocks?.flatMap(block => block.fields) ?? [])]
      if (collectRelations(nested, true).length) throw new OperationError('UNSUPPORTED_FIELD_STORAGE', `Relationships inside ${field.type} field "${field.path}" are unsupported because JSONB cannot enforce referential integrity.`)
      return []
    }
    if (field.type === 'relationship') {
      if (nestedInJson) throw new OperationError('UNSUPPORTED_FIELD_STORAGE', `Relationship "${field.path}" cannot be stored inside JSONB.`)
      return [field]
    }
    return field.fields ? collectRelations(field.fields, nestedInJson) : []
  })
}

function isRecord(value: unknown): value is Readonly<Record<string, import('@aonida/backend').DatabaseValue>> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

export function physicalIdentifier(value: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(value)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Identifier "${value}" must begin with a letter and contain only letters, numbers, underscores, or hyphens.`)
  const normalized = value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('-', '_').toLowerCase()
  return normalized.length <= 63 ? normalized : `${normalized.slice(0, 54)}_${hash(normalized)}`
}

function reserveTable(tables: Set<string>, name: string, model: string): void {
  if (tables.has(name)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Model or relation "${model}" maps to a table name already generated: "${name}".`)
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
