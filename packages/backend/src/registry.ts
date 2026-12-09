import { normalizeDashboardText } from './i18n.js'
import type { LocalizedDashboardText } from './i18n.js'
import { isSafeRichTextUrl } from './rich-text/url.js'
import { fail, isValidOperationMessage } from './errors.js'
import type { ArrayField, Block, BlocksField, Config, Field, FieldTypeDefinition, FieldValueValidationContext, GroupField, JsonValue, Model, Module, RelationshipField, SelectField } from './types.js'
import type { OperationMessage } from './errors.js'

const reservedFields = new Set(['id', 'parent_id', 'locale', 'locale_id', 'created_at', 'updated_at', 'document_id', 'singleton_key', 'published_at', '_status'])

export class FieldRegistry {
  readonly #opaqueReferenceTypes = new Set<string>()
  readonly #types = new Map<string, FieldTypeDefinition>()
  readonly #owners = new Map<string, string>()

  register(definition: FieldTypeDefinition, source: string, owner = 'core'): void {
    if (!definition.type.trim()) fail('INVALID_FIELD', `Empty field type registered by "${source}".`)
    if (this.#types.has(definition.type)) fail('INVALID_FIELD', `Field type "${definition.type}" is already registered; conflict from "${source}".`)
    if (definition.searchText !== undefined && (definition.searchText !== true || definition.referenceFree !== true || definition.dataType !== 'string')) {
      fail('INVALID_FIELD', `Search text for "${definition.type}" requires a reference-free scalar string field type.`)
    }
    this.#types.set(definition.type, { ...definition })
    this.#owners.set(definition.type, owner)
    if (source !== 'core' && definition.referenceFree !== true) this.#opaqueReferenceTypes.add(definition.type)
  }

  hasOpaqueReferences(type: string): boolean { return this.#opaqueReferenceTypes.has(type) }
  dashboardRendererOwner(type: string): string | undefined {
    const definition = this.#types.get(type)
    const owner = this.#owners.get(type)
    if (!definition || !owner || owner === 'core' || definition.referenceFree !== true ||
      !['string', 'number', 'boolean', 'date', 'datetime', 'json'].includes(definition.dataType)) return undefined
    return owner
  }
  get(type: string): FieldTypeDefinition | undefined {
    const definition = this.#types.get(type)
    return definition ? { ...definition } : undefined
  }
  validateValue(type: string, value: JsonValue, context: FieldValueValidationContext): OperationMessage | undefined {
    const definition = this.#types.get(type)
    const presentation = definition?.validateValue?.(value, context)
    if (presentation === undefined) return undefined
    const owner = this.#owners.get(type) ?? 'core'
    if (owner === 'core' || !isValidOperationMessage(presentation) ||
      !presentation.key.startsWith(`modules.${owner}.`) || !/^modules\.[\w-]+(?:\.[\w-]+)+$/.test(presentation.key)) {
      fail('INVALID_CONFIG', `Custom field validator for "${type}" must return a translation under modules.${owner}.`)
    }
    return presentation
  }
  validate(field: Field, modelId: string, path = modelId, active = new Set<object>()): void {
    if (typeof field !== 'object' || field === null) fail('INVALID_FIELD', `Field at "${path}" must be an object.`)
    if (active.has(field)) fail('INVALID_FIELD', `Circular field definition at "${path}".`)
    active.add(field)
    if (!field.name?.trim()) fail('INVALID_FIELD', `Field at "${path}" has no name.`)
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(field.name)) fail('INVALID_FIELD', `Field name "${field.name}" at "${path}" must be a camelCase identifier.`)
    if (reservedFields.has(field.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase())) fail('RESERVED_FIELD', `Field "${field.name}" at "${path}" conflicts with system metadata after snake_case mapping.`)
    const definition = this.#types.get(field.type)
    if (!definition) fail('UNKNOWN_FIELD_TYPE', `Unknown field type "${field.type}" at ${path}.${field.name}.`)
    validateFieldConfiguration(field, definition, path)
    definition.validate?.(field)
    if (isGroupField(field) || isArrayField(field)) validateNestedFields(field.fields, modelId, `${path}.${field.name}`, active, this)
    if (field.type === 'table' && 'columns' in field && field.columns) for (const column of field.columns) {
      const columnPath = `${path}.${field.name}.columns`
      this.validate(column, modelId, columnPath, active)
      validateTableColumnDefault(column, columnPath)
    }
    if (isBlocksField(field)) {
      const blockIds = new Set<string>()
      for (const block of field.blocks) {
        const id = typeof block === 'string' ? block : block.id
        if (blockIds.has(id)) fail('INVALID_FIELD', `Block "${id}" is listed more than once at "${path}.${field.name}".`)
        blockIds.add(id)
        if (typeof block !== 'string') validateBlock(block, `${path}.${field.name}`, active, this, modelId)
      }
    }
    active.delete(field)
  }
}

export class ModuleRegistry {
  readonly #modules = new Map<string, Module>()
  readonly ordered: readonly Module[]
  constructor(ordered: readonly Module[]) {
    this.ordered = ordered.map(cloneModule)
    for (const module of this.ordered) this.#modules.set(module.id, module)
  }
  get(id: string): Module | undefined {
    const module = this.#modules.get(id)
    return module ? cloneModule(module) : undefined
  }
}

export class BlockRegistry {
  readonly #blocks = new Map<string, Block>()
  register(block: Block, moduleId: string, fields: FieldRegistry): void {
    validateBlock(block, `module:${moduleId}`, new Set(), fields, moduleId)
    if (this.#blocks.has(block.id)) fail('INVALID_FIELD', `Block id "${block.id}" is registered more than once (module "${moduleId}").`)
    this.#blocks.set(block.id, cloneBlock(block))
  }
  get(id: string): Block | undefined {
    const block = this.#blocks.get(id)
    return block ? cloneBlock(block) : undefined
  }
  getAll(): readonly Block[] { return [...this.#blocks.values()].map(cloneBlock) }
}

export interface RegisteredModel {
  readonly model: Model
  readonly extensions: readonly { readonly module: string; readonly fields: readonly Field[] }[]
}

export class ModelRegistry {
  readonly #models = new Map<string, RegisteredModel>()
  constructor(models: readonly Model[], modules: readonly Module[], fields: FieldRegistry) {
    for (const model of models) {
      validateModelShape(model)
      if (this.#models.has(model.id)) fail('DUPLICATE_MODEL', `Model id "${model.id}" is registered more than once.`)
      this.#models.set(model.id, { model: cloneModel(model), extensions: [] })
    }
    for (const module of modules) for (const model of module.models ?? []) {
      validateModelShape(model)
      if (this.#models.has(model.id)) fail('DUPLICATE_MODEL', `Model id "${model.id}" from module "${module.id}" conflicts with an existing model.`)
      this.#models.set(model.id, { model: cloneModel(model), extensions: [] })
    }
    for (const entry of this.#models.values()) validateFields(entry.model, fields)
    const byId = new Map<string, { model: Model; extensions: { module: string; fields: Field[] }[] }>()
    for (const [id, entry] of this.#models) byId.set(id, { model: cloneModel(entry.model), extensions: [] })
    for (const module of modules) for (const extension of module.extensions ?? []) {
      const target = byId.get(extension.model)
      if (!target) fail('UNKNOWN_EXTENSION_TARGET', `Module "${module.id}" extends unknown model "${extension.model}".`)
      const existing = new Set(target.model.fields.map(field => field.name))
      for (const applied of target.extensions) for (const field of applied.fields) existing.add(field.name)
      for (const field of extension.fields) {
        fields.validate(field, extension.model)
        if (existing.has(field.name)) fail('FIELD_EXTENSION_CONFLICT', `Module "${module.id}" field "${field.name}" conflicts on model "${extension.model}".`)
        existing.add(field.name)
      }
      target.extensions.push({ module: module.id, fields: extension.fields.map(cloneField) })
      target.model = { ...target.model, fields: [...target.model.fields, ...extension.fields.map(cloneField)] }
    }
    for (const [id, entry] of byId) {
      validateFields(entry.model, fields)
      this.#models.set(id, { model: entry.model, extensions: entry.extensions })
    }
  }

  get(id: string): Model | undefined {
    const model = this.#models.get(id)?.model
    return model ? cloneModel(model) : undefined
  }
  getAll(): readonly Model[] { return [...this.#models.values()].map(entry => cloneModel(entry.model)) }
  getExtensions(id: string): RegisteredModel['extensions'] {
  return (this.#models.get(id)?.extensions ?? []).map(extension => ({ module: extension.module, fields: extension.fields.map(cloneField) }))
  }
}

export function resolveModules(input: readonly Module[] = []): readonly Module[] {
  const modules = new Map<string, Module>()
  for (const module of input) {
    if (!module.id.trim()) fail('INVALID_CONFIG', 'Module id cannot be empty.')
    if (modules.has(module.id)) fail('DUPLICATE_MODULE', `Module id "${module.id}" is registered more than once.`)
    modules.set(module.id, module)
  }
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const result: Module[] = []
  const visit = (id: string): void => {
    const current = state.get(id)
    if (current === 'done') return
    if (current === 'visiting') {
      const start = stack.indexOf(id)
      fail('MODULE_CYCLE', `Circular module dependency: ${[...stack.slice(start), id].join(' -> ')}.`)
    }
    const module = modules.get(id)
    if (!module) fail('MISSING_DEPENDENCY', `Module dependency "${id}" is not registered.`)
    state.set(id, 'visiting'); stack.push(id)
    for (const dependency of module.dependencies ?? []) visit(dependency)
    stack.pop(); state.set(id, 'done'); result.push(module)
  }
  for (const module of input) visit(module.id)
  return result
}

/** Validate declarative module contributions against the final dependency-resolved schema. */
export function validateModuleContributions(modules: readonly Module[], models: ModelRegistry): void {
  for (const module of modules) {
    const ruleIds = new Set<string>()
    for (const rule of module.qualityRules ?? []) {
      if (!/^[a-z][a-z0-9._-]*$/.test(rule.id) || ruleIds.has(rule.id) || typeof rule.evaluate !== 'function') {
        fail('INVALID_CONFIG', `Module "${module.id}" has an invalid or duplicate content quality rule identifier.`)
      }
      ruleIds.add(rule.id)
    }
    const searchable = new Set<string>()
    for (const contribution of module.searchableFields ?? []) {
      const model = models.get(contribution.model)
      const key = `${contribution.model}`
      if (!model || searchable.has(key) || !Array.isArray(contribution.fields) || contribution.fields.length === 0) {
        fail('INVALID_CONFIG', `Module "${module.id}" has an invalid searchable field contribution for "${contribution.model}".`)
      }
      searchable.add(key)
      const seen = new Set<string>()
      for (const name of contribution.fields) {
        if (typeof name !== 'string' || seen.has(name)) {
          fail('INVALID_CONFIG', `Module "${module.id}" must declare unique search paths on "${contribution.model}".`)
        }
        seen.add(name)
      }
    }
  }
}

export function registerBuiltinFields(registry: FieldRegistry): void {
  for (const [type, dataType] of [
    ['text', 'string'], ['textarea', 'string'], ['identifier', 'string'], ['link', 'string'], ['number', 'number'], ['checkbox', 'boolean'],
    ['select', 'string'], ['date', 'date'], ['datetime', 'datetime'], ['json', 'json'], ['mediaFraming', 'json'], ['assetUsage', 'json'], ['richText', 'richText'],
    ['group', 'group'], ['array', 'array'], ['blocks', 'blocks'], ['relationship', 'relationship'], ['table', 'json'],
  ] as const) registry.register({ type, dataType }, 'core')
}

function validateModelShape(model: Model): void {
  if (!model.id?.trim()) fail('INVALID_MODEL', 'Model id cannot be empty.')
  if (model.access !== undefined) {
    const operations = new Set(['read', 'create', 'update', 'delete', 'restore', 'publish', 'unpublish', 'revision'])
    if (!model.access || typeof model.access !== 'object' || Array.isArray(model.access) ||
      Object.entries(model.access).some(([operation, rule]) => !operations.has(operation) ||
        !(typeof rule === 'boolean' || typeof rule === 'function' || (rule !== null && typeof rule === 'object' && !Array.isArray(rule))))) {
      fail('INVALID_MODEL', `Model "${model.id}" has an invalid record access configuration.`)
    }
  }
  if (!Array.isArray(model.fields)) fail('INVALID_MODEL', `Model "${model.id}" must declare a fields array.`)
  if (model.singleton !== undefined && model.singleton !== false && model.singleton !== true) fail('INVALID_MODEL', `Model "${model.id}" has an invalid singleton discriminator.`)
  if (model.publishing !== undefined && typeof model.publishing !== 'boolean') fail('INVALID_MODEL', `Model "${model.id}" publishing must be a boolean.`)
  if (model.content !== undefined && (!isObject(model.content) || typeof model.content.public !== 'boolean' || Object.keys(model.content).some(key => key !== 'public'))) {
    fail('INVALID_MODEL', `Model "${model.id}" content access must contain only a public boolean.`)
  }
  if (model.localization !== undefined && !['none', 'field', 'document'].includes(model.localization)) fail('INVALID_MODEL', `Model "${model.id}" has invalid localization mode "${String(model.localization)}".`)
  if ('upload' in model && model.upload !== undefined && typeof model.upload !== 'boolean' && (typeof model.upload !== 'object' || model.upload === null)) fail('INVALID_MODEL', `Model "${model.id}" upload must be a boolean or options object.`)
  if (model.hierarchy !== undefined && model.hierarchy !== true) fail('INVALID_MODEL', `Model "${model.id}" hierarchy must be true when configured.`)
  if (model.orderable !== undefined && model.orderable !== true) fail('INVALID_MODEL', `Model "${model.id}" orderable must be true when configured.`)
  if (model.path !== undefined && (!isObject(model.path) || Object.keys(model.path).some(key => key !== 'mode') || !['slug', 'path'].includes(model.path.mode as string))) fail('INVALID_MODEL', `Model "${model.id}" path.mode must be "slug" or "path".`)
  if (model.hierarchy && (model.singleton || ('upload' in model && model.upload))) fail('INVALID_MODEL', `Hierarchy can only be enabled on an ordinary collection, not "${model.id}".`)
  if (model.orderable && (model.singleton || ('upload' in model && model.upload))) fail('INVALID_MODEL', `Ordering can only be enabled on an ordinary collection, not "${model.id}".`)
  if (model.path?.mode === 'path' && !model.hierarchy) fail('INVALID_MODEL', `Path mode "path" requires hierarchy on "${model.id}".`)
  if (model.singleton && 'upload' in model && model.upload) fail('INVALID_MODEL', `Singleton "${model.id}" cannot enable uploads.`)
  if ('upload' in model && model.upload && model.publishing) fail('INVALID_MODEL', `Upload collection "${model.id}" cannot enable publishing until media file reference lifecycle is supported.`)
  if ('upload' in model && model.upload && (model.localization ?? 'document') !== 'none') fail('INVALID_MODEL', `Upload collection "${model.id}" currently requires localization: "none".`)
}

function validateFields(model: Model, fields: FieldRegistry): void {
  const names = new Set<string>()
  for (const field of model.fields) {
    fields.validate(field, model.id)
    if (names.has(field.name)) fail('DUPLICATE_FIELD', `Field "${field.name}" is declared more than once on model "${model.id}".`)
    names.add(field.name)
  }
  const modelPath = `model "${model.id}"`
  const tabs = isObject(model.admin) && Array.isArray(model.admin.tabs) ? model.admin.tabs : undefined
  if (!tabs?.length) {
    validateFieldSections(model.fields, modelPath)
    return
  }
  const byName = new Map(model.fields.map(field => [field.name, field]))
  const assigned = new Set<string>()
  for (const tab of tabs) {
    if (!isObject(tab) || !Array.isArray(tab.fields) || !tab.fields.every((name): name is string => typeof name === 'string')) continue
    const scopedFields = tab.fields.flatMap(name => {
      assigned.add(name)
      const field = byName.get(name)
      return field ? [field] : []
    })
    validateFieldSections(scopedFields, `${modelPath}.admin.tabs.${String(tab.id)}`)
  }
  validateFieldSections(model.fields.filter(field => !assigned.has(field.name)), `${modelPath}.General`)
}

function validateNestedFields(nested: readonly Field[], modelId: string, path: string, active: Set<object>, registry: FieldRegistry): void {
  if (!Array.isArray(nested)) fail('INVALID_FIELD', `Structural field "${path}" must define a fields array.`)
  const names = new Set<string>()
  for (const child of nested) {
    registry.validate(child, modelId, path, active)
    if (names.has(child.name)) fail('DUPLICATE_FIELD', `Nested field "${child.name}" is duplicated at "${path}".`)
    names.add(child.name)
  }
  validateFieldSections(nested, path)
}

function validateFieldSections(fields: readonly Field[], path: string): void {
  const sections = new Map<string, string>()
  const closedSections = new Set<string>()
  let activeSection: string | undefined
  const ordered = fields.map((field, index) => ({ field, index })).sort((left, right) =>
    (left.field.admin?.order ?? left.index) - (right.field.admin?.order ?? right.index) || left.index - right.index,
  )
  for (const { field } of ordered) {
    const section = field.admin?.section
    if (section?.id !== activeSection) {
      if (activeSection !== undefined) closedSections.add(activeSection)
      activeSection = section?.id
      if (activeSection !== undefined && closedSections.has(activeSection)) {
        fail('INVALID_FIELD', `Fields in section "${activeSection}" at "${path}" must be contiguous after editor ordering.`)
      }
    }
    if (!section) continue
    const signature = JSON.stringify([canonicalDashboardText(section.label), section.description === undefined ? null : canonicalDashboardText(section.description)])
    const existing = sections.get(section.id)
    if (existing !== undefined && existing !== signature) {
      fail('INVALID_FIELD', `Fields in section "${section.id}" at "${path}" must use the same label and description.`)
    }
    sections.set(section.id, signature)
  }
}

function canonicalDashboardText(value: LocalizedDashboardText): string {
  return typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))))
}

function validateBlock(block: Block, path: string, active: Set<object>, fields: FieldRegistry, modelId: string): void {
  if (typeof block !== 'object' || block === null || !block.id?.trim()) fail('INVALID_FIELD', `Block at "${path}" must have a non-empty id.`)
  for (const key of Object.keys(block)) if (!['id', 'label', 'description', 'icon', 'summary', 'fields'].includes(key)) {
    fail('INVALID_FIELD', `Block option "${key}" is not supported at "${path}.${block.id}".`)
  }
  if (block.label !== undefined) validateDashboardText(block.label, `${path}.${block.id}.label`)
  if (block.description !== undefined) validateDashboardText(block.description, `${path}.${block.id}.description`)
  if (block.icon !== undefined && !['text', 'media', 'quote', 'code', 'link', 'document'].includes(block.icon)) {
    fail('INVALID_FIELD', `Block icon at "${path}.${block.id}.icon" must be a supported semantic icon name.`)
  }
  if (block.summary !== undefined && (!Array.isArray(block.summary) || block.summary.length > 4 || !block.summary.every(name => typeof name === 'string'))) {
    fail('INVALID_FIELD', `Block summary at "${path}.${block.id}.summary" must contain at most four field names.`)
  }
  if (!/^[a-z][a-z0-9-]*$/.test(block.id)) fail('INVALID_FIELD', `Block id "${block.id}" at "${path}" must begin with a lowercase letter and contain lowercase letters, numbers, or hyphens.`)
  if (active.has(block)) fail('INVALID_FIELD', `Circular block definition at "${path}.${block.id}".`)
  active.add(block)
  if (!Array.isArray(block.fields)) fail('INVALID_FIELD', `Block "${block.id}" at "${path}" must define a fields array.`)
  const names = new Set<string>()
  for (const field of block.fields) {
    fields.validate(field, modelId, `${path}.${block.id}`, active)
    if (names.has(field.name)) fail('DUPLICATE_FIELD', `Block field "${field.name}" is duplicated in block "${block.id}".`)
    names.add(field.name)
  }
  validateFieldSections(block.fields, `${path}.${block.id}`)
  active.delete(block)
}

function validateFieldConfiguration(field: Field, definition: FieldTypeDefinition, path: string): void {
  const baseKeys = ['name', 'type', 'label', 'description', 'required', 'localized', 'defaultValue', 'unique', 'trackChanges', 'content', 'admin']
  const specificKeys: Readonly<Record<string, readonly string[]>> = {
    text: ['minLength', 'maxLength'],
    textarea: ['minLength', 'maxLength', 'minRows', 'maxRows'],
    identifier: ['from', 'previousName'],
    number: ['min', 'max'],
    select: ['options'],
    group: ['fields'],
    array: ['fields', 'minRows', 'maxRows'],
    blocks: ['blocks', 'minRows', 'maxRows'],
    table: ['columns', 'maxColumns', 'maxRows', 'allowedColumnTypes'],
    relationship: ['relationTo', 'hasMany', 'inverse', 'assignment'],
    assetUsage: ['relationTo'],
    richText: ['editor'],
  }
  const allowed = new Set([...baseKeys, ...(specificKeys[field.type] ?? [])])
  for (const key of Object.keys(field)) if (!allowed.has(key) && !definition.allowedProperties?.includes(key)) fail('INVALID_FIELD', `Property "${key}" is not valid for field type "${field.type}" at "${path}.${field.name}".`)
  if (field.type === 'identifier') {
    if (!('from' in field) || typeof field.from !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.from)) {
      fail('INVALID_FIELD', `Identifier "${path}.${field.name}" requires a root text source field name in "from".`)
    }
    if ('previousName' in field && (typeof field.previousName !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.previousName))) {
      fail('INVALID_FIELD', `Identifier "${path}.${field.name}" must have a valid former field name.`)
    }
    for (const key of ['localized', 'unique', 'required', 'defaultValue'] as const) {
      if (Object.hasOwn(field, key)) fail('INVALID_FIELD', `Identifier "${path}.${field.name}" does not accept "${key}".`)
    }
  }
  if (field.label !== undefined) validateDashboardText(field.label, `${path}.${field.name}.label`)
  if (field.description !== undefined) validateDashboardText(field.description, `${path}.${field.name}.description`)
  if (field.admin !== undefined) validateFieldAdmin(field.admin, field.type, `${path}.${field.name}.admin`)
  for (const key of ['required', 'localized', 'unique'] as const) if (field[key] !== undefined && typeof field[key] !== 'boolean') fail('INVALID_FIELD', `${key} at "${path}.${field.name}" must be a boolean.`)
  if (field.unique && ['group', 'array', 'blocks'].includes(field.type)) fail('INVALID_FIELD', `unique is not supported on structural field "${path}.${field.name}".`)
  if (field.trackChanges !== undefined && typeof field.trackChanges !== 'boolean') fail('INVALID_FIELD', `trackChanges at "${path}.${field.name}" must be a boolean.`)
  if (field.content !== undefined) {
    if (!isObject(field.content) || typeof field.content.public !== 'boolean') fail('INVALID_FIELD', `content at "${path}.${field.name}" must declare a public boolean.`)
    const access = field.content
    const operators = ['equals', 'notEquals', 'in', 'contains', 'startsWith', 'endsWith', 'gt', 'gte', 'lt', 'lte', 'exists']
    const mediaProperties = ['id', 'url', 'filename', 'mimeType', 'width', 'height', 'size', 'duration', 'alt', 'caption', 'poster', 'framing', 'crop', 'focalPoint']
    if (access.public === false && Object.keys(access).some(key => key !== 'public') ||
        access.filter !== undefined && (!Array.isArray(access.filter) || access.filter.some(operator => !operators.includes(operator)) || new Set(access.filter).size !== access.filter.length) ||
        access.sort !== undefined && typeof access.sort !== 'boolean' ||
        access.search !== undefined && typeof access.search !== 'boolean' ||
        access.media !== undefined && (!Array.isArray(access.media) || access.media.some(name => !mediaProperties.includes(name)) || new Set(access.media).size !== access.media.length) ||
        field.type !== 'assetUsage' && access.media !== undefined ||
        field.type === 'assetUsage' && access.public && (!Array.isArray(access.media) || access.media.length === 0) ||
        Object.keys(access).some(key => !['public', 'filter', 'sort', 'search', 'media'].includes(key))) {
      fail('INVALID_FIELD', `content access at "${path}.${field.name}" contains unsupported or inconsistent options.`)
    }
  }
  if (field.defaultValue !== undefined && ['array', 'blocks'].includes(field.type)) fail('INVALID_FIELD', `defaultValue is not supported for ${field.type} field "${path}.${field.name}" until the Operations Engine can assign stable item identities.`)
  if (field.type === 'table') validateTableField(field as import('./types.js').TableField, path, definition, (column, columnPath) => {
    const tableColumnTypes = new Set(['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link'])
    if (!tableColumnTypes.has(column.type)) fail('INVALID_FIELD', `Unsupported table column type "${column.type}" at "${columnPath}".`)
  })
  const minimum = 'min' in field ? field.min : 'minLength' in field ? field.minLength : 'minRows' in field ? field.minRows : undefined
  const maximum = 'max' in field ? field.max : 'maxLength' in field ? field.maxLength : 'maxRows' in field ? field.maxRows : undefined
  const numericLimit = field.type === 'number'
  for (const [key, value] of [['minimum', minimum], ['maximum', maximum]] as const) if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || (!numericLimit && (!Number.isInteger(value) || value < 0)))) fail('INVALID_FIELD', `${key} at "${path}.${field.name}" must be ${numericLimit ? 'a finite number' : 'a non-negative integer'}.`)
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) fail('INVALID_FIELD', `Minimum exceeds maximum at "${path}.${field.name}".`)
  if (isSelectField(field)) {
    if (!Array.isArray(field.options) || field.options.length === 0) fail('INVALID_FIELD', `Select field "${path}.${field.name}" needs at least one option.`)
    const optionValues = new Set<string>()
    for (const option of field.options) {
      if (typeof option !== 'object' || option === null || typeof option.value !== 'string' || typeof option.label === 'string' && !option.label.trim() || !option.value.trim() || optionValues.has(option.value)) fail('INVALID_FIELD', `Select options at "${path}.${field.name}" need non-empty labels and unique non-empty values.`)
      validateDashboardText(option.label, `${path}.${field.name}.options.${option.value}`)
      optionValues.add(option.value)
    }
    if (typeof field.defaultValue === 'string' && !optionValues.has(field.defaultValue)) fail('INVALID_FIELD', `Default value is not a select option at "${path}.${field.name}".`)
  }
  if (isRelationshipField(field)) {
    if (!field.relationTo.trim()) fail('INVALID_FIELD', `relationTo at "${path}.${field.name}" cannot be empty.`)
    if (field.hasMany !== undefined && typeof field.hasMany !== 'boolean') fail('INVALID_FIELD', `hasMany at "${path}.${field.name}" must be a boolean.`)
    if (field.hasMany && field.unique) fail('INVALID_FIELD', `A hasMany relationship cannot be unique at "${path}.${field.name}".`)
    if (field.inverse !== undefined && (typeof field.inverse !== 'string' || !/^[a-z][a-zA-Z0-9_]*$/.test(field.inverse))) fail('INVALID_FIELD', `inverse at "${path}.${field.name}" must be a field name.`)
    if (field.assignment !== undefined && (field.assignment !== 'non-overlapping' || field.hasMany !== true)) fail('INVALID_FIELD', `assignment at "${path}.${field.name}" only supports "non-overlapping" on hasMany relationships.`)
  }
  if (field.defaultValue !== undefined) validateDefault(field.defaultValue, definition.dataType, field, path)
  if (field.type === 'richText' && 'editor' in field && field.editor !== undefined) {
    if (!isObject(field.editor)) fail('INVALID_FIELD', `editor at "${path}.${field.name}" must be an object.`)
    const editor = field.editor as { features?: unknown; exclude?: unknown }
    if (editor.features !== undefined && (!Array.isArray(editor.features) || !editor.features.every(value => typeof value === 'string' && value.trim()) || new Set(editor.features).size !== editor.features.length)) fail('INVALID_FIELD', `editor.features at "${path}.${field.name}" must contain unique feature names.`)
    if (editor.exclude !== undefined && (!Array.isArray(editor.exclude) || !editor.exclude.every(value => value === 'table' || value === 'taskList') || new Set(editor.exclude).size !== editor.exclude.length)) fail('INVALID_FIELD', `editor.exclude at "${path}.${field.name}" contains an unsupported or duplicate built-in feature.`)
    for (const key of Object.keys(editor)) if (key !== 'features' && key !== 'exclude') fail('INVALID_FIELD', `Editor option "${key}" is not supported at "${path}.${field.name}".`)
  }
}

function validateTableField(field: import('./types.js').TableField, path: string, _definition: FieldTypeDefinition,
  validateType: (column: Field, path: string) => void): void {
  const maxColumns = field.maxColumns ?? 100
  const maxRows = field.maxRows ?? 1000
  if (!Number.isInteger(maxColumns) || maxColumns < 1 || maxColumns > 100) fail('INVALID_FIELD', `table maxColumns at "${path}.${field.name}" must be an integer from 1 to 100.`)
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 2000) fail('INVALID_FIELD', `table maxRows at "${path}.${field.name}" must be an integer from 1 to 2000.`)
  const supported = new Set(['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link'])
  if (field.allowedColumnTypes !== undefined && (!Array.isArray(field.allowedColumnTypes) || field.allowedColumnTypes.length === 0 ||
    field.allowedColumnTypes.some(type => !supported.has(type)) || new Set(field.allowedColumnTypes).size !== field.allowedColumnTypes.length)) {
    fail('INVALID_FIELD', `table allowedColumnTypes at "${path}.${field.name}" must contain unique supported scalar types.`)
  }
  if (field.columns === undefined) return
  if (!Array.isArray(field.columns) || field.columns.length === 0 || field.columns.length > maxColumns) {
    fail('INVALID_FIELD', `fixed table "${path}.${field.name}" must define between 1 and ${maxColumns} columns.`)
  }
  const names = new Set<string>()
  for (const column of field.columns) {
    const columnPath = `${path}.${field.name}.columns`
    validateType(column, columnPath)
    if (field.allowedColumnTypes && !field.allowedColumnTypes.includes(column.type as import('./types.js').TableColumnType)) {
      fail('INVALID_FIELD', `Table column type "${column.type}" is excluded by allowedColumnTypes at "${columnPath}.${column.name}".`)
    }
    if (names.has(column.name)) fail('INVALID_FIELD', `Duplicate table column identity "${column.name}" at "${columnPath}".`)
    names.add(column.name)
    if (!column.label || typeof column.label !== 'string' && !Object.values(column.label).some(value => typeof value === 'string' && value.trim())) {
      fail('INVALID_FIELD', `Table column "${column.name}" at "${columnPath}" requires a non-empty label.`)
    }
    for (const key of Object.keys(column)) if (!['name', 'type', 'label', 'description', 'required', 'defaultValue', 'min', 'max', 'minLength', 'maxLength', 'options'].includes(key)) {
      fail('INVALID_FIELD', `Table column option "${key}" is not supported at "${columnPath}.${column.name}".`)
    }
  }
}

function validateTableColumnDefault(column: Field, path: string): void {
  if (column.defaultValue === undefined) return
  const minimum = 'min' in column ? column.min : undefined
  const maximum = 'max' in column ? column.max : undefined
  const minimumLength = 'minLength' in column ? column.minLength : undefined
  const maximumLength = 'maxLength' in column ? column.maxLength : undefined
  if (column.type === 'number' && typeof column.defaultValue === 'number' &&
      (minimum !== undefined && column.defaultValue < minimum || maximum !== undefined && column.defaultValue > maximum)) {
    fail('INVALID_FIELD', `Table column defaultValue is outside its numeric constraints at "${path}.${column.name}".`)
  }
  if ((column.type === 'text' || column.type === 'textarea') && typeof column.defaultValue === 'string' &&
      (minimumLength !== undefined && column.defaultValue.length < minimumLength || maximumLength !== undefined && column.defaultValue.length > maximumLength)) {
    fail('INVALID_FIELD', `Table column defaultValue is outside its text constraints at "${path}.${column.name}".`)
  }
}

function validateFieldAdmin(value: Field['admin'], fieldType: string, path: string): void {
  if (!isObject(value)) fail('INVALID_FIELD', `Admin presentation metadata at "${path}" must be an object.`)
  for (const key of Object.keys(value)) if (!['order', 'section', 'condition', 'conditionDescription', 'currency'].includes(key)) {
    fail('INVALID_FIELD', `Admin presentation option "${key}" is not supported at "${path}".`)
  }
  if (value.currency !== undefined && (fieldType !== 'number' || typeof value.currency !== 'string' || !/^[A-Za-z]{3}$/.test(value.currency))) {
    fail('INVALID_FIELD', `Admin currency at "${path}.currency" requires a number field and a three-letter currency code.`)
  }
  if (value.order !== undefined && (typeof value.order !== 'number' || !Number.isSafeInteger(value.order) || Math.abs(value.order) > 10_000)) {
    fail('INVALID_FIELD', `Admin presentation order at "${path}.order" must be an integer from -10000 to 10000.`)
  }
  if (value.section !== undefined) {
    if (!isObject(value.section) || Object.keys(value.section).some(key => !['id', 'label', 'description'].includes(key)) ||
        typeof value.section.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(value.section.id)) {
      fail('INVALID_FIELD', `Admin section at "${path}.section" must have a stable lowercase id, label, and optional description.`)
    }
    validateDashboardText(value.section.label as LocalizedDashboardText, `${path}.section.label`)
    if (value.section.description !== undefined) validateDashboardText(value.section.description as LocalizedDashboardText, `${path}.section.description`)
  }
  if (value.conditionDescription !== undefined) validateDashboardText(value.conditionDescription as LocalizedDashboardText, `${path}.conditionDescription`)
  if (value.conditionDescription !== undefined && value.condition === undefined) {
    fail('INVALID_FIELD', `"${path}.conditionDescription" requires a condition.`)
  }
  if (value.condition === undefined) return
  if (!isObject(value.condition)) fail('INVALID_FIELD', `Condition at "${path}.condition" must be an object.`)
  const condition = value.condition
  for (const key of Object.keys(condition)) if (!['field', 'equals', 'notEquals', 'in', 'notIn'].includes(key)) {
    fail('INVALID_FIELD', `Condition option "${key}" is not supported at "${path}.condition".`)
  }
  if (typeof condition.field !== 'string' || !/^(?:\$root\.)?[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(condition.field)) {
    fail('INVALID_FIELD', `Condition at "${path}.condition.field" must be a field name or dot-separated field path, optionally prefixed with "$root.".`)
  }
  const operators = ['equals', 'notEquals', 'in', 'notIn'].filter(key => Object.hasOwn(condition, key))
  if (operators.length !== 1) fail('INVALID_FIELD', `Condition at "${path}.condition" must define exactly one comparison operator.`)
  const operator = operators[0]!
  const expected = condition[operator as keyof typeof condition]
  if (operator === 'in' || operator === 'notIn') {
    if (!Array.isArray(expected) || expected.length === 0 || !expected.every(item => isJsonValue(item))) {
      fail('INVALID_FIELD', `Condition "${operator}" at "${path}.condition" must contain at least one JSON value.`)
    }
  } else if (!isJsonValue(expected)) {
    fail('INVALID_FIELD', `Condition "${operator}" at "${path}.condition" must be a JSON value.`)
  }
}

function isJsonValue(value: unknown, active = new Set<object>()): value is import('./types.js').JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (active.has(value)) return false
  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) return false
  }
  active.add(value)
  const valid = Array.isArray(value)
    ? value.every(item => isJsonValue(item, active))
    : Object.values(value).every(item => isJsonValue(item, active))
  active.delete(value)
  return valid
}

function validateDefault(value: import('./types.js').JsonValue, dataType: FieldTypeDefinition['dataType'], field: Field, path: string): void {
  const matches = dataType === 'string' || dataType === 'date' || dataType === 'datetime' ? typeof value === 'string'
    : dataType === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : dataType === 'boolean' ? typeof value === 'boolean'
      : dataType === 'json' ? true
        : dataType === 'richText' ? isObject(value) && value['type'] === 'doc'
          : dataType === 'group' ? isObject(value)
            : dataType === 'array' || dataType === 'blocks' ? Array.isArray(value)
              : dataType === 'relationship' ? typeof value === 'string' || (Array.isArray(value) && value.every(item => typeof item === 'string'))
                : false
  if (!matches) fail('INVALID_FIELD', `defaultValue does not match ${dataType} at "${path}.${field.name}".`)
  if (field.type === 'link' && typeof value === 'string' && value !== '' && !isSafeRichTextUrl(value)) {
    fail('INVALID_FIELD', `Link defaultValue at "${path}.${field.name}" must be a safe URL or content reference.`)
  }
  if (field.type === 'date' && typeof value === 'string' && !isValidDate(value)) fail('INVALID_FIELD', `date defaultValue at "${path}.${field.name}" must be a valid YYYY-MM-DD date.`)
  if (field.type === 'datetime' && typeof value === 'string' && !isValidDateTime(value)) fail('INVALID_FIELD', `datetime defaultValue at "${path}.${field.name}" must be an ISO date-time with a timezone.`)
}

function isObject(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}
function isValidDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value))
}

function cloneBlock(block: Block): Block { return { ...block, ...(block.summary ? { summary: [...block.summary] } : {}), fields: block.fields.map(cloneField) } }

function cloneField(field: Field): Field {
  const content = field.content ? {
    ...field.content,
    ...(field.content.filter ? { filter: [...field.content.filter] } : {}),
    ...(field.content.media ? { media: [...field.content.media] } : {}),
  } : undefined
  const contentProperty = content ? { content } : {}
  const adminProperty = field.admin ? { admin: cloneConfiguration(field.admin) } : {}
  if (isGroupField(field) || isArrayField(field)) return { ...field, ...contentProperty, ...adminProperty, fields: field.fields.map(cloneField) }
  if (isBlocksField(field)) return { ...field, ...contentProperty, ...adminProperty, blocks: field.blocks.map(block => typeof block === 'string' ? block : cloneBlock(block)) }
  if (isSelectField(field)) return { ...field, ...contentProperty, ...adminProperty, options: field.options.map(option => ({ ...option })) }
  return { ...field, ...contentProperty, ...adminProperty }
}

function isGroupField(field: Field): field is GroupField { return field.type === 'group' && 'fields' in field }
function isArrayField(field: Field): field is ArrayField { return field.type === 'array' && 'fields' in field }
function isBlocksField(field: Field): field is BlocksField { return field.type === 'blocks' && 'blocks' in field }
function isSelectField(field: Field): field is SelectField { return field.type === 'select' && 'options' in field }
function isRelationshipField(field: Field): field is RelationshipField { return field.type === 'relationship' && 'relationTo' in field }


function cloneModel(model: Model): Model {
  return { ...model, ...(model.search ? { search: structuredClone(model.search) } : {}), ...(model.admin ? { admin: cloneConfiguration(model.admin) } : {}), fields: model.fields.map(cloneField) }
}

function cloneConfiguration<T>(value: T): T {
  try { return structuredClone(value) } catch { return value }
}

function cloneModule(module: Module): Module {
  return {
    ...module,
    ...(module.dashboardTranslations ? { dashboardTranslations: structuredClone(module.dashboardTranslations) } : {}),
    ...(module.dependencies ? { dependencies: [...module.dependencies] } : {}),
    ...(module.models ? { models: module.models.map(cloneModel) } : {}),
    ...(module.fields ? { fields: module.fields.map(field => ({ ...field })) } : {}),
    ...(module.extensions ? { extensions: module.extensions.map(extension => ({ model: extension.model, fields: extension.fields.map(cloneField) })) } : {}),
    ...(module.blocks ? { blocks: module.blocks.map(cloneBlock) } : {}),
    ...(module.searchableFields ? { searchableFields: module.searchableFields.map(item => ({ model: item.model, fields: [...item.fields] })) } : {}),
    ...(module.qualityRules ? { qualityRules: module.qualityRules.map(rule => ({ ...rule })) } : {}),
    ...(module.permissions ? { permissions: module.permissions.map(permission => ({ ...permission, label: typeof permission.label === 'string' ? permission.label : { ...permission.label } })) } : {}),
  }
}

export function validateConfig(config: Config): void {
  if (!config || !Array.isArray(config.models)) fail('INVALID_CONFIG', 'Config must include a models array.')
  if (config.contentAPI !== undefined) {
    const options = config.contentAPI
    if (!isObject(options) || Object.keys(options).some(key => !['cursorSecret', 'publicMediaUrl', 'publicMediaCollections', 'redirectsPublic'].includes(key)) ||
        options.cursorSecret !== undefined && (typeof options.cursorSecret !== 'string' || new TextEncoder().encode(options.cursorSecret).byteLength < 32) ||
        options.publicMediaUrl !== undefined && typeof options.publicMediaUrl !== 'function' ||
        options.redirectsPublic !== undefined && typeof options.redirectsPublic !== 'boolean') {
      fail('INVALID_CONFIG', 'Content API configuration contains an invalid cursorSecret, publicMediaUrl, or redirectsPublic value.')
    }
    const collections = options.publicMediaCollections
    if (collections !== undefined && (!Array.isArray(collections) || new Set(collections).size !== collections.length ||
      collections.some(id => typeof id !== 'string' || !id.trim()))) {
      fail('INVALID_CONFIG', 'Content API publicMediaCollections must list unique upload collection IDs.')
    }
  }
}

function validateDashboardText(value: LocalizedDashboardText, path: string): void {
  try { normalizeDashboardText(value, path) }
  catch (error) { fail('INVALID_FIELD', error instanceof Error ? error.message : `Invalid text at ${path}.`) }
}
