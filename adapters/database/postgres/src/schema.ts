import { OperationError } from '@klnap/cms'
import type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from '@klnap/cms/database'

export type PhysicalDataType = 'text' | 'doublePrecision' | 'boolean' | 'date' | 'timestamp' | 'jsonb' | 'smallint' | 'integer'

export interface PhysicalColumn {
  readonly name: string
  readonly fieldPath?: readonly string[]
  readonly dataType: PhysicalDataType
  readonly unique: boolean
  readonly defaultValue?: import('@klnap/cms').DatabaseValue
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
  readonly models: readonly PostgresModelSchema[]
}

export function compilePostgresSchema(schema: CompiledSchema): PostgresSchema {
  const tableNames = new Set<string>(['editorial_comment_threads', 'editorial_comments', 'content_trash', 'tbd_search'])
  if (schema.models.some(model => model.upload)) {
    for (const table of ['media_references', 'media_objects', 'media_index_state']) tableNames.add(table)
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
  return { models }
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

function addFieldColumns(field: CompiledField, kind: 'document' | 'localized', parentPath: readonly string[], columns: PhysicalColumn[], names: Set<string>, modelId: string, inheritedDefault?: Readonly<Record<string, import('@klnap/cms').DatabaseValue>>): void {
  const path = [...parentPath, field.name]
  if (field.type === 'group') {
    const defaults = isRecord(field.defaultValue) ? field.defaultValue : inheritedDefault
    for (const child of field.fields ?? []) addFieldColumns(child, kind, path, columns, names, modelId, defaults)
    return
  }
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
    unique: field.unique,
    ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : inheritedDefault && field.name in inheritedDefault ? { defaultValue: inheritedDefault[field.name] } : {}),
    ...(field.type === 'relationship' ? { relationTo: field.relationTo } : {}),
  })
}

function physicalDataType(field: CompiledField, modelId: string): PhysicalDataType {
  switch (field.dataType) {
    case 'string': return 'text'
    case 'number': return 'doublePrecision'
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

function isRecord(value: unknown): value is Readonly<Record<string, import('@klnap/cms').DatabaseValue>> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

export function generateDrizzleSchemaSource(schema: CompiledSchema): string {
  const physical = compilePostgresSchema(schema)
  const modelSymbols = new Map(physical.models.map(entry => [entry.model.id, symbolName(entry.model.id)]))
  if (new Set(modelSymbols.values()).size !== modelSymbols.size) throw new OperationError('PHYSICAL_NAME_COLLISION', 'Models collide on generated TypeScript schema exports.')
  const lines = [
    '// Generated from the compiled schema. Do not edit by hand.',
    "import { boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core'",
    "import { sql } from 'drizzle-orm'",
    '',
  ]
  lines.push(
    'export const contentTrash = pgTable("content_trash", {',
    "  model: text('model').notNull(), documentId: text('document_id').notNull(),",
    "  trashedAt: timestamp('trashed_at', { withTimezone: true }).notNull(), actorId: text('actor_id'),",
    '}, table => [primaryKey({ columns: [table.model, table.documentId] })])',
    '',
  )
  lines.push(
    'export const cmsContentLocales = pgTable("cms_content_locales", {',
    "  code: text('code').primaryKey(), label: text('label').notNull(), direction: text('direction').notNull(), flag: text('flag'),",
    '}, table => [',
    "  check('ck_cms_content_locale_code', sql`length(${table.code}) BETWEEN 1 AND 128`),",
    "  check('ck_cms_content_locale_label', sql`length(btrim(${table.label})) BETWEEN 1 AND 120 AND ${table.label} = btrim(${table.label})`),",
    "  check('ck_cms_content_locale_direction', sql`${table.direction} IN ('ltr', 'rtl')`),",
    "  check('ck_cms_content_locale_flag', sql`${table.flag} IS NULL OR ${table.flag} ~ '^[A-Z]{2}$'`),",
    "  uniqueIndex('uq_cms_content_locale_code_ci').on(sql`lower(${table.code})`),",
    '])',
    '',
    'export const cmsProjectSettings = pgTable("cms_project_settings", {',
    "  id: smallint('id').primaryKey(), projectName: text('project_name').notNull(),",
    "  defaultLocale: text('default_locale').notNull().references(() => cmsContentLocales.code, { onDelete: 'restrict' }),",
    "  initializedAt: timestamp('initialized_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),",
    '}, table => [',
    "  check('ck_cms_project_settings_singleton', sql`${table.id} = 1`),",
    "  check('ck_cms_project_name', sql`length(btrim(${table.projectName})) BETWEEN 1 AND 120 AND ${table.projectName} = btrim(${table.projectName})`),",
    '])',
    '',
    'export const cmsModelLocalePolicies = pgTable("cms_model_locale_policies", {',
    "  model: text('model').notNull(), locale: text('locale').notNull().references(() => cmsContentLocales.code, { onDelete: 'restrict' }),",
    '}, table => [',
    '  primaryKey({ columns: [table.model, table.locale] }),',
    "  check('ck_cms_model_locale_policy_model', sql`length(btrim(${table.model})) >= 1 AND ${table.model} = btrim(${table.model})`),",
    "  index('ix_cms_model_locale_policies_locale').on(table.locale),",
    '])',
    '',
  )
  lines.push(
    'export const operationLogs = pgTable("operation_logs", {',
    `  id: text('id').primaryKey(),`,
    `  operationId: text('operation_id').notNull(),`,
    `  correlationId: text('correlation_id').notNull(),`,
    `  action: text('action').notNull(),`,
    `  actorType: text('actor_type').notNull(),`,
    `  actorId: text('actor_id'),`,
    `  source: text('source').notNull(),`,
    `  resourceType: text('resource_type').notNull(),`,
    `  resourceModel: text('resource_model'),`,
    `  resourceId: text('resource_id').notNull(),`,
    `  locale: text('locale'),`,
    `  scope: text('scope'),`,
    `  versionBefore: integer('version_before'),`,
    `  versionAfter: integer('version_after'),`,
    `  changedFields: text('changed_fields').array().notNull().default([]),`,
    `  changes: jsonb('changes').notNull().default([]),`,
    `  revisionReferences: text('revision_references').array().notNull().default([]),`,
    `  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),`,
    `}, (table) => [`,
    `  index('ix_operation_logs_resource_created').on(table.resourceType, table.resourceModel, table.resourceId, table.createdAt, table.id),`,
    `  index('ix_operation_logs_action_created').on(table.action, table.createdAt, table.id),`,
    `  index('ix_operation_logs_operation').on(table.operationId),`,
    `  index('ix_operation_logs_correlation').on(table.correlationId),`,
    `])`,
    '',
  )
  lines.push(
    `export const editorialCommentThreads = pgTable('editorial_comment_threads', {`,
    `  id: text('id').primaryKey(), model: text('model').notNull(), documentId: text('document_id').notNull(),`,
    `  anchorKey: text('anchor_key').notNull(), anchor: jsonb('anchor').notNull(),`,
    `  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),`,
    `  resolvedAt: timestamp('resolved_at', { withTimezone: true }), resolvedBy: jsonb('resolved_by'),`,
    `  version: integer('version').notNull().default(1),`,
    `}, table => [`,
    `  check('ck_comment_resolution', sql\`(\${table.resolvedAt} IS NULL) = (\${table.resolvedBy} IS NULL)\`),`,
    `  index('ix_comment_threads_document').on(table.model, table.documentId, table.createdAt, table.id),`,
    "  index('ix_comment_threads_model_locale').on(table.model, sql`${table.anchor} ->> 'locale'`),",
    `])`,
    `export const editorialComments = pgTable('editorial_comments', {`,
    `  id: text('id').primaryKey(), threadId: text('thread_id').notNull().references(() => editorialCommentThreads.id, { onDelete: 'cascade' }),`,
    `  isRoot: boolean('is_root').notNull(), author: jsonb('author').notNull(), content: jsonb('content').notNull(),`,
    `  replyToCommentId: text('reply_to_comment_id'),`,
    `  createdAt: timestamp('created_at', { withTimezone: true }).notNull(), editedAt: timestamp('edited_at', { withTimezone: true }),`,
    `  version: integer('version').notNull().default(1),`,
    `}, table => [`,
    `  check('ck_comment_reply_target_root', sql\`NOT \${table.isRoot} OR \${table.replyToCommentId} IS NULL\`),`,
    `  uniqueIndex('ux_comment_thread_root').on(table.threadId).where(sql\`\${table.isRoot}\`),`,
    `  index('ix_comment_thread_replies').on(table.threadId, table.createdAt, table.id),`,
    `])`,
    '',
  )
  if (schema.models.some(model => model.upload)) lines.push(
    `export const mediaReferences = pgTable('media_references', {`,
    `  assetModel: text('asset_model').notNull(),`,
    `  assetId: text('asset_id').notNull(),`,
    `  ownerModel: text('owner_model').notNull(),`,
    `  ownerId: text('owner_id').notNull(),`,
    `  scope: text('scope').notNull(),`,
    `  recordId: text('record_id').notNull(),`,
    `  locale: text('locale').notNull(),`,
    `  path: text('path').notNull(),`,
    `}, (table) => [`,
    `  primaryKey({ columns: [table.assetModel, table.assetId, table.ownerModel, table.ownerId, table.scope, table.recordId, table.locale, table.path] }),`,
    `  index('ix_media_references_owner').on(table.ownerModel, table.ownerId, table.scope),`,
    `  index('ix_media_references_locale_owner').on(table.locale, table.ownerModel),`,
    `])`,
    `export const mediaObjects = pgTable('media_objects', {`,
    `  model: text('model').notNull(),`,
    `  id: text('id').notNull(),`,
    `  storage: text('storage').notNull(),`,
    `  state: text('state').notNull(),`,
    `  kind: text('kind'),`,
    `  file: jsonb('file'),`,
    `  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),`,
    `}, (table) => [primaryKey({ columns: [table.model, table.id] })])`,
    `export const mediaIndexState = pgTable('media_index_state', {`,
    `  id: text('id').primaryKey(),`,
    `  schema: text('schema').notNull(),`,
    `})`,
    '',
  )
  const tableSymbols = new Map<string, string>()
  for (const entry of physical.models) {
    const modelName = modelSymbols.get(entry.model.id)!
    tableSymbols.set(entry.document.name, modelName)
    if (entry.localized) tableSymbols.set(entry.localized.name, `${modelName}Locales`)
    lines.push(...drizzleModelTable(entry.document, entry.model, modelName, entry, modelSymbols))
    if (entry.localized) lines.push(...drizzleModelTable(entry.localized, entry.model, `${modelName}Locales`, entry, modelSymbols))
    if (entry.publishedDocument) lines.push(...drizzleModelTable(entry.publishedDocument, entry.model, `${modelName}Published`, entry, modelSymbols))
    if (entry.publishedLocalized) lines.push(...drizzleModelTable(entry.publishedLocalized, entry.model, `${modelName}PublishedLocales`, entry, modelSymbols))
    if (entry.revisionTable) lines.push(...drizzleRevisionTable(entry.revisionTable, entry.document.name, `${modelName}Revisions`))
  }
  for (const entry of physical.models) for (const relation of entry.relations) {
    const relationSymbol = `${modelSymbols.get(entry.model.id)!}${pascal(relation.path.join('_'))}Relations`
    const sourceSymbol = tableSymbols.get(relation.sourceTable)!
    const targetSymbol = modelSymbols.get(relation.targetModel)!
    lines.push(`export const ${relationSymbol} = pgTable(${quote(relation.name)}, {`)
    lines.push(`  sourceId: text('source_id').notNull().references(() => ${sourceSymbol}.id, { onDelete: 'cascade' }),`)
    lines.push(`  targetId: text('target_id').notNull().references(() => ${targetSymbol}.id),`)
    lines.push(`  position: integer('position').notNull(),`)
    lines.push(`}, (table) => [`)
    lines.push(`  primaryKey({ name: ${quote(constraintName('pk', relation.name))}, columns: [table.sourceId, table.targetId] }),`)
    lines.push(`  unique(${quote(constraintName('uq', relation.name, 'position'))}).on(table.sourceId, table.position),`)
    lines.push(`  index(${quote(constraintName('ix', relation.name, 'target'))}).on(table.targetId),`)
    lines.push('])', '')
    if (relation.publishedName && relation.publishedSourceTable) {
      const publishedSymbol = `${relationSymbol}Published`
      const sourcePublishedSymbol = relation.publishedSourceTable === entry.publishedLocalized?.name ? `${modelSymbols.get(entry.model.id)!}PublishedLocales` : `${modelSymbols.get(entry.model.id)!}Published`
      lines.push(`export const ${publishedSymbol} = pgTable(${quote(relation.publishedName)}, {`)
      lines.push(`  sourceId: text('source_id').notNull().references(() => ${sourcePublishedSymbol}.id, { onDelete: 'cascade' }),`)
      lines.push(`  targetId: text('target_id').notNull().references(() => ${modelSymbols.get(relation.targetModel)}.id),`)
      lines.push(`  position: integer('position').notNull(),`)
      lines.push(`}, (table) => [`)
      lines.push(`  primaryKey({ name: ${quote(constraintName('pk', relation.publishedName))}, columns: [table.sourceId, table.targetId] }),`)
      lines.push(`  unique(${quote(constraintName('uq', relation.publishedName, 'position'))}).on(table.sourceId, table.position),`)
      lines.push(`  index(${quote(constraintName('ix', relation.publishedName, 'target'))}).on(table.targetId),`)
      lines.push('])', '')
    }
  }
  return `${lines.join('\n')}\n`
}

function drizzleRevisionTable(name: string, _documentTable: string, symbol: string): string[] {
  return [
    `export const ${symbol} = pgTable(${quote(name)}, {`,
    `  id: text('id').primaryKey(),`,
    `  documentId: text('document_id').notNull().references(() => ${symbol.replace(/Revisions$/, '')}.id, { onDelete: 'cascade' }),`,
    `  scope: text('scope').notNull(),`,
    `  locale: text('locale'),`,
    `  operation: text('operation').notNull(),`,
    `  operationId: text('operation_id'),`,
    `  version: integer('version').notNull(),`,
    `  snapshot: jsonb('snapshot').notNull(),`,
    `  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),`,
    `}, (table) => [`,
    `  index(${quote(constraintName('ix', name, 'document_created'))}).on(table.documentId, table.createdAt),`,
    `  index(${quote(constraintName('ix', name, 'locale'))}).on(table.locale).where(sql\`${'${table.locale} IS NOT NULL'}\`),`,
    `])`,
    '',
  ]
}

function drizzleModelTable(table: PhysicalTable, model: CompiledModel, symbol: string, entry: PostgresModelSchema, symbols: ReadonlyMap<string, string>): string[] {
  const lines = [`export const ${symbol} = pgTable(${quote(table.name)}, {`]
  for (const column of table.columns) {
    const property = column.fieldPath ? camelCase(column.fieldPath) : systemProperty(column.name)
    lines.push(`  ${quote(property)}: ${columnExpression(column, symbols)},`)
  }
  const constraints: string[] = []
  if (table.kind === 'localized') {
    // Foreign key is emitted as a lazy column reference below so forward and cyclic model references remain valid.
    constraints.push(`unique(${quote(constraintName('uq', table.name, 'parent_locale'))}).on(table.parentId, table.locale)`)
    // A locale-scoped unique field already supplies a locale-leading index.
    if (!table.columns.some(column => column.unique && column.fieldPath)) {
      constraints.push(`index(${quote(constraintName('ix', table.name, 'locale'))}).on(table.locale)`)
    }
  }
  if (model.singleton && table.kind === 'document') {
    constraints.push(`unique(${quote(constraintName('uq', table.name, 'singleton'))}).on(table.singletonKey)`)
    constraints.push(`check(${quote(constraintName('ck', table.name, 'singleton'))}, sql\`${'${table.singletonKey} = 1'}\`)`)
  }
  for (const column of table.columns) {
    if (column.unique && column.fieldPath) {
      const property = camelCase(column.fieldPath)
      const columns = table.kind === 'localized' ? `table.locale, table[${quote(property)}]` : `table[${quote(property)}]`
      constraints.push(`unique(${quote(constraintName('uq', table.name, ...column.fieldPath.map(physicalIdentifier)))}).on(${columns})`)
    }
    if (column.relationTo && column.fieldPath) {
      const property = camelCase(column.fieldPath)
      constraints.push(`index(${quote(constraintName('ix', table.name, ...column.fieldPath.map(physicalIdentifier)))}).on(table[${quote(property)}])`)
    }
  }
  if (constraints.length) {
    lines.push('}, (table) => [')
    for (const constraint of constraints) lines.push(`  ${constraint},`)
    lines.push('])')
  } else lines.push('})')
  lines.push('')
  return lines
}

function columnExpression(column: PhysicalColumn, symbols: ReadonlyMap<string, string>): string {
  let expression: string
  switch (column.dataType) {
    case 'text': expression = `text(${quote(column.name)})`; break
    case 'doublePrecision': expression = `doublePrecision(${quote(column.name)})`; break
    case 'boolean': expression = `boolean(${quote(column.name)})`; break
    case 'date': expression = `date(${quote(column.name)})`; break
    case 'timestamp': expression = `timestamp(${quote(column.name)}, { withTimezone: true, mode: 'date' })`; break
    case 'jsonb': expression = `jsonb(${quote(column.name)})`; break
    case 'smallint': expression = `smallint(${quote(column.name)}).notNull()`; break
    case 'integer': expression = `integer(${quote(column.name)})`; break
  }
  if (column.name === 'id') expression += '.primaryKey()'
  else if (['parent_id', 'locale', 'created_at', 'updated_at', 'version'].includes(column.name)) expression += '.notNull()'
  if (column.relationTo) expression += `.references(() => ${symbols.get(column.relationTo)}.id${column.name === 'parent_id' ? ", { onDelete: 'cascade' }" : ''})`
  if (['created_at', 'updated_at'].includes(column.name)) expression += '.defaultNow()'
  if (column.name === 'published_at') expression += ''
  else if (column.defaultValue !== undefined) expression += `.default(${drizzleDefault(column)})`
  return expression
}

function drizzleDefault(column: PhysicalColumn): string {
  const value = column.defaultValue
  if (column.dataType === 'jsonb') return `sql.raw(${quote(`'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`)})`
  return JSON.stringify(value)
}

function systemProperty(name: string): string {
  if (name === 'singleton_key') return 'singletonKey'
  if (name === 'parent_id') return 'parentId'
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

function physicalIdentifier(value: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(value)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Identifier "${value}" must begin with a letter and contain only letters, numbers, underscores, or hyphens.`)
  const normalized = value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('-', '_').toLowerCase()
  return normalized.length <= 63 ? normalized : `${normalized.slice(0, 54)}_${hash(normalized)}`
}

function reserveTable(tables: Set<string>, name: string, model: string): void {
  if (tables.has(name)) throw new OperationError('PHYSICAL_NAME_COLLISION', `Model or relation "${model}" maps to a table name already generated: "${name}".`)
  tables.add(name)
}

function constraintName(...parts: string[]): string {
  const fullName = parts.join('_')
  return fullName.length <= 63 ? fullName : `${fullName.slice(0, 54)}_${hash(fullName)}`
}

function hash(value: string): string {
  let state = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) state = Math.imul(state ^ value.charCodeAt(index), 0x01000193)
  return (state >>> 0).toString(16).padStart(8, '0')
}

function symbolName(id: string): string { return pascal(id.replaceAll('-', '_')) }
function pascal(value: string): string { return value.split(/[^A-Za-z0-9]+/).filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join('') }
function camelCase(path: readonly string[]): string {
  const [first = '', ...rest] = path
  return first + rest.map(part => part[0]!.toUpperCase() + part.slice(1)).join('')
}
function quote(value: string): string { return JSON.stringify(value) }
