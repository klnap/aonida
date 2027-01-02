import { modelDefaults, resolveModel } from './defaults.js'
import { telephoneOptions } from './telephone.js'
import { isTextField } from './text-field.js'
import { paginationLimits } from './pagination.js'
import { normalizeModule, validModuleName, moduleMetadata } from './module-definition.js'
import { validDate, validDateTime } from './validation.js'
import { Workflow, type AnyWorkflow } from '../../../modules/workflows/contracts.js'
import { checkKeys, unknownDeclaration } from '../declaration-checks.js'
import { normalizeDashboardText } from "./i18n.js"
import { compareDecimals, normalizeBigInteger, normalizeDecimal } from './exact-number.js'
import type { LocalizedDashboardText } from "./i18n.js"
import { isSafeRichTextUrl } from "../../../modules/content/rich-text/url.js"
import { fail, isValidOperationMessage, OperationError } from '../errors.js'
import type { ArrayField, Block, BlocksField, AppDefinition, Field, FieldTypeDefinition, FieldValueValidationContext, GroupField, JsonValue, Model, Module, RelationshipField, SelectField } from './types.js'
import { defaultDocumentIdPrefix, validateDocumentIdPrefix } from './identity.js'
import type { OperationMessage } from '../errors.js'
import { registry, toJSONSchema } from 'zod'
import type { Operation } from '../application/instance.js'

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
      !['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime', 'json'].includes(definition.dataType)) return undefined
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
    if (!definition) unknownDeclaration('UNKNOWN_FIELD_TYPE', `Unknown field type "${field.type}" at ${path}.${field.name}.`, `${path}.${field.name}.type`, field.type, this.#types.keys())
    if ('rules' in field) fail('INVALID_FIELD', `Replace rules with validate at ${path}.${field.name}.`)
    validateFieldConfiguration(field, definition, path)
    if (field.admin?.translate === true && !['text', 'textarea', 'richText'].includes(field.type) &&
        (this.#owners.get(field.type) === 'core' || definition.dataType !== 'string')) {
      fail('INVALID_FIELD', `Translation opt-in at "${path}.${field.name}" requires text or a custom string field.`)
    }
    if ('validate' in field && field.validate !== undefined && typeof field.validate !== 'function' && (!field.validate || typeof field.validate.safeParseAsync !== 'function')) {
      fail('INVALID_FIELD', `Validation for "${path}.${field.name}" must be a Zod schema.`)
    }
    try { definition.validate?.(field) }
    catch (cause) {
      throw new OperationError('INVALID_FIELD', `Invalid configuration for field "${path}.${field.name}".`, { cause })
    }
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

// Only contract structure belongs in Management discovery. Omit Zod metadata,
// example values and default data. Reject opaque or open result subtrees.
function publicSchema(schema: InputSchema, io: 'input' | 'output') {
  return toJSONSchema(schema, { io, metadata: registry(), cycles: 'throw', override({ jsonSchema }) {
    for (const key of ['description', 'examples', 'default', 'title', '$id']) delete jsonSchema[key]
    if (jsonSchema.$ref || io === 'output' && (
      !jsonSchema.type && !jsonSchema.enum && !Object.hasOwn(jsonSchema, 'const') && !jsonSchema.anyOf && !jsonSchema.oneOf ||
      jsonSchema.type === 'object' && jsonSchema.additionalProperties !== false
    )) throw new Error('Unsupported Management schema.')
  } })
}
type InputSchema = Operation<unknown, unknown>['input']

export class ModuleRegistry {
  readonly #modules = new Map<string, Module>()
  readonly #workflows = new Map<string, AnyWorkflow>()
  getWorkflow(name: string) { return this.#workflows.get(name) }
  readonly #operations = new Map<string, { owner: string; declaration: Operation<any, any>; snapshot: Operation<any, any> }>()
  readonly ordered: readonly Module[]
  readonly #disabledOperations: Set<string>
  constructor(ordered: readonly Module[], inactive: readonly Module[] = []) {
    this.#disabledOperations = new Set(inactive.flatMap(module => module.operations?.map(op => op.name) ?? []))
    const events = new Set<string>()
    this.ordered = ordered.map(cloneModule)
    for (const module of this.ordered) {
      if (module.setup !== undefined && typeof module.setup !== 'function') {
        fail('INVALID_CONFIG', `Module "${module.name}" setup must be a function.`)
      }
      for (const event of module.events ?? []) {
        if (!event || !/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(event.name) || typeof event.schema?.parse !== 'function' || events.has(event.name))
          fail('INVALID_CONFIG', `Invalid or duplicate event declaration in module "${module.name}".`)
        checkKeys(event, event.name, { name: true, schema: true, durable: true })
        events.add(event.name)
      }
      if (module.subscriptions !== undefined && (!Array.isArray(module.subscriptions) || module.subscriptions.some(handler => typeof handler !== 'function'))) {
        fail('INVALID_CONFIG', `Module "${module.name}" subscriptions must be an array of per-app setup functions.`)
      }
      for (const workflow of module.workflows ?? []) {
        try { Workflow(workflow) } catch { fail('INVALID_CONFIG', 'Invalid workflow declaration.') }
        if (this.#workflows.has(workflow.name) || !Object.isFrozen(workflow))
          fail('INVALID_CONFIG', 'Register each workflow once with Workflow().')
        this.#workflows.set(workflow.name, workflow)
      }
      if (module.operations !== undefined && !Array.isArray(module.operations)) {
        fail('INVALID_CONFIG', `Module "${module.name}" operations must be an array.`)
      }
      for (const operation of module.operations ?? []) {
        if (!operation || typeof operation !== 'object' || !['query', 'mutation'].includes(operation.kind) ||
          operation.kind === 'query' && (operation.idempotent || operation.authorizeReplay) || !/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(operation.name) ||
          !operation.input || typeof operation.input.parse !== 'function' || typeof operation.input.safeParse !== 'function' ||
          operation.output !== undefined && typeof operation.output?.parseAsync !== 'function' ||
          !operation.access || typeof operation.access !== 'object' || Array.isArray(operation.access) ||
          typeof operation.access.permission !== 'string' || !operation.access.permission ||
          operation.access.additionalPermissions !== undefined && (!Array.isArray(operation.access.additionalPermissions) ||
            operation.access.additionalPermissions.some((permission: unknown) => typeof permission !== 'string' || !permission) ||
            new Set(operation.access.additionalPermissions).size !== operation.access.additionalPermissions.length) ||
          typeof operation.run !== 'function') {
          fail('INVALID_CONFIG', `Module "${module.name}" contributes an invalid application operation.`)
        }
        if (operation.workflow !== undefined && operation.workflow !== 'transactional' ||
          operation.revision !== undefined && (typeof operation.revision !== 'string' || !operation.revision || operation.revision.length > 120))
          fail('INVALID_CONFIG', 'Invalid Operation workflow classification or revision.')
        const budget = operation.rateLimit
        if (operation.management !== undefined && typeof operation.management !== 'boolean' ||
          operation.idempotent !== undefined && typeof operation.idempotent !== 'boolean' ||
          (operation.idempotent || operation.management) && !operation.output ||
          operation.idempotent && typeof operation.authorizeReplay !== 'function' ||
          budget !== undefined && (!budget || !Number.isSafeInteger(budget.limit) || budget.limit < 1 || budget.limit > 1000000 ||
            !Number.isSafeInteger(budget.window) || budget.window < 1 || budget.window > 86400))
          fail('INVALID_CONFIG', `Check output, authorizeReplay and rate limit for "${operation.name}".`)
        checkKeys(operation, operation.name, { kind: true, management: true, idempotent: true, authorizeReplay: true, rateLimit: true, workflow: true, revision: true, name: true, input: true, output: true, access: true, run: true })
        if (this.#operations.has(operation.name)) fail('DUPLICATE_OPERATION', `Application operation "${operation.name}" is registered more than once.`)
        const access = Object.freeze({ ...operation.access,
          ...(operation.access.additionalPermissions ? { additionalPermissions: Object.freeze([...operation.access.additionalPermissions]) } : {}),
        })
        const snapshot = Object.freeze({ ...operation, access, ...(budget && { rateLimit: Object.freeze({ ...budget }) }) })
        if (operation.management) {
          try {
            const input = publicSchema(operation.input, 'input')
            const output = publicSchema(operation.output!, 'output')
            if (!output.type || output.type === 'object' && output.additionalProperties !== false) throw new Error()
            this.management.set(operation.name, { input, output, operation: snapshot })
          } catch {
            fail('INVALID_CONFIG', `Management operation "${operation.name}" needs representable JSON schemas and an explicit, closed output type.`)
          }
        }
        this.#operations.set(operation.name, { owner: module.name, declaration: operation, snapshot })
      }
      this.#modules.set(module.name, module)
    }
  }
  get(id: string): Module | undefined {
    const module = this.#modules.get(id)
    return module ? cloneModule(module) : undefined
  }
  /** Safe inventory only. Transport schema generation stays behind explicit exposure. */
  describeOperations() {
    return Array.from(this.#operations.values(), ({ owner, snapshot }) => ({
      name: snapshot.name, owner, kind: snapshot.kind, management: snapshot.management === true,
      permission: snapshot.access.permission, additionalPermissions: [...snapshot.access.additionalPermissions ?? []],
      humanOnly: snapshot.access.humanOnly === true, idempotent: snapshot.idempotent === true,
      rateLimited: !!snapshot.rateLimit, outputValidated: !!snapshot.output,
    }))
  }
  readonly management = new Map<string, { input: object; output: object; operation: Operation<any, any> }>()
  getOperation(request: string | Operation<any, any>): Operation<any, any> | undefined {
    if (typeof request === 'string') return this.#operations.get(request)?.snapshot
    if (!request.name || !['query', 'mutation'].includes(request.kind)) return undefined
    const registered = this.#operations.get(request.name)
    // Standalone operations remain valid, but cannot shadow a module contract.
    if (!registered) return this.#disabledOperations.has(request.name) ? undefined : request
    return request === registered.declaration || request === registered.snapshot ? registered.snapshot : undefined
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
  constructor(models: readonly Model[], modules: readonly Module[], fields: FieldRegistry,
    options: Pick<AppDefinition, 'defaults' | 'extensions' | 'presentation'> = {}) {
    const defaults = modelDefaults(options.defaults)
    const owners = new Map<string, string>()
    const add = (declaration: Model, source: string, inherit = true) => {
      const resolved = resolveModel(declaration, (declaration.inheritDefaults ?? inherit) ? defaults : undefined)
      const model = options.presentation && resolved.presentation === undefined
        ? { ...resolved, presentation: true } : resolved
      validateModelShape(model)
      const previous = owners.get(model.id)
      if (previous) fail('DUPLICATE_MODEL', `Model "${model.id}" is registered more than once by ${previous} and ${source}.`)
      owners.set(model.id, source)
      this.#models.set(model.id, { model: cloneModel(model), extensions: [] })
    }
    for (const model of models) add(model, 'Config.models')
    for (const module of modules) for (const model of module.models ?? []) add(model, module.name, module.inheritDefaults === true)

    const apply = (extension: import('./types.js').ModelExtension, source: string, module?: Module) => {
      const target = this.#models.get(extension.model)
      if (!target) fail('UNKNOWN_EXTENSION_TARGET', `"${source}" extends unknown model "${extension.model}".`)
      const owner = owners.get(extension.model)!
      const consent = target.model.allowExtensions
      // A declaration is portable data, never proof of a module's authority.
      if (module && (!Array.isArray(consent) || !consent.includes(module.name)))
        fail('FIELD_EXTENSION_CONFLICT', `Model "${extension.model}" must allow extensions from "${module.name}" in allowExtensions.`)
      if (module && owner !== 'Config.models' && owner !== module.name &&
          !module.modules?.required?.includes(owner))
        fail('FIELD_EXTENSION_CONFLICT', `Module "${module.name}" must require "${owner}" to extend "${extension.model}".`)
      const existing = new Map(target.model.fields.map(field => [field.name, owner]))
      for (const applied of target.extensions) for (const field of applied.fields) existing.set(field.name, applied.module)
      for (const field of extension.fields) {
        const previous = existing.get(field.name)
        if (previous) fail('FIELD_EXTENSION_CONFLICT', `Field "${extension.model}.${field.name}" from "${source}" conflicts with "${previous}".`)
        existing.set(field.name, source)
      }
      const added = extension.fields.map(cloneField)
      this.#models.set(extension.model, {
        model: { ...target.model, fields: [...target.model.fields, ...added] },
        extensions: [...target.extensions, { module: source, fields: added }],
      })
    }
    for (const module of modules) for (const extension of module.extensions ?? []) apply(extension, module.name, module)
    if (options.extensions !== undefined && !Array.isArray(options.extensions))
      fail('INVALID_CONFIG', 'Config.extensions must be an array.')
    for (const [index, extension] of (options.extensions ?? []).entries()) {
      if (extension?.kind === 'module') continue
      if (extension?.kind !== 'model' || !Array.isArray(extension.fields))
        fail('INVALID_CONFIG', 'Use Model.extend() in Config.extensions.')
      apply(extension, 'Config.extensions[' + index + ']')
    }
    for (const entry of this.#models.values()) validateFields(entry.model, fields)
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
  if (!Array.isArray(input)) fail('INVALID_CONFIG', 'AppConfig.modules must be an array.')
  const modules = new Map<string, Module>()
  for (const raw of input) {
    const module = normalizeModule(raw)
    if (!module || typeof module !== 'object' || Array.isArray(module) || !validModuleName(module.name)) {
      fail('INVALID_CONFIG', 'Each module must have a camelCase name.')
    }
    if (['id', 'dependencies', 'requires', 'optionalRequires'].some(key => key in module) ||
        module.modules !== undefined && (!module.modules || typeof module.modules !== 'object' || Array.isArray(module.modules) ||
          Object.keys(module.modules).some(key => key !== 'required' && key !== 'optional'))) {
      fail('INVALID_CONFIG', `Module "${module.name}" must use modules.required and modules.optional.`)
    }
    if (module.enabled !== undefined && typeof module.enabled !== 'boolean') fail('INVALID_CONFIG', 'Module enabled must be boolean.')
    if (module.api !== undefined && typeof module.api !== 'function' ||
        module.services !== undefined && (!isObject(module.services) || Object.entries(module.services).some(([key, factory]) =>
          !validModuleName(key) || typeof factory !== 'function'))) fail('INVALID_CONFIG', 'Declare module services and public API as factories.')
    if (module.permissions !== undefined && (!isObject(module.permissions) || Object.getPrototypeOf(module.permissions) !== Object.prototype))
      fail('INVALID_CONFIG', 'Use a permission action-to-label map.')
    if (module.inheritDefaults !== undefined && typeof module.inheritDefaults !== 'boolean')
      fail('INVALID_CONFIG', 'Expected a boolean inheritDefaults for module ' + module.name)
    moduleMetadata(module)
    checkKeys<Omit<Module, '__requiresConfiguration' | 'contributions'>>(module, 'module.' + module.name, { inheritDefaults: true, enabled: true, options: true, title: true, description: true, version: true, license: true, author: true, services: true, api: true, migrations: true, name: true, modules: true, setup: true, events: true, subscriptions: true, models: true, fields: true, blocks: true, richTextFeatures: true, extensionPoints: true, additions: true, extensions: true, dashboardTranslations: true, searchableFields: true, qualityRules: true, permissions: true, notificationOverrides: true, notificationChannels: true, notifications: true, hooks: true, jobs: true, workflows: true, operations: true, redirects: true, initializeImportExport: true })
    for (const [label, dependencies] of [['modules.required', module.modules?.required], ['modules.optional', module.modules?.optional]] as const) {
      if (dependencies !== undefined && (!Array.isArray(dependencies) || dependencies.some((dependency: unknown) => !validModuleName(dependency)))) {
        fail('INVALID_CONFIG', `Module "${module.name}" ${label} must contain camelCase module names.`)
      }
    }
    if (module.modules?.required?.includes(module.name) || module.modules?.optional?.includes(module.name))
      fail('MODULE_CYCLE', `Circular module dependency: ${module.name} -> ${module.name}.`)
    if (new Set([...(module.modules?.required ?? []), ...(module.modules?.optional ?? [])]).size !== (module.modules?.required?.length ?? 0) + (module.modules?.optional?.length ?? 0)) {
      fail('INVALID_CONFIG', `Module "${module.name}" requirements must be unique and cannot be both required and optional.`)
    }
    for (const key of ['events', 'subscriptions', 'operations', 'jobs', 'workflows', 'models', 'notifications', 'notificationOverrides', 'notificationChannels', 'qualityRules'] as const) {
      if (module[key] !== undefined && !Array.isArray(module[key])) fail('INVALID_CONFIG', `Module "${module.name}" ${key} must be an array.`)
    }
    if (modules.has(module.name)) {
      fail('DUPLICATE_MODULE', `Module name "${module.name}" is registered more than once. Remove the duplicate registration or rename the custom module and update references to it.`)
    }
    modules.set(module.name, module)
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
    if (!module) unknownDeclaration('MISSING_DEPENDENCY', `Missing module dependency: ${[...stack, id].join(' -> ')}.`, 'modules.required', id, modules.keys())
    if (module.enabled === false) fail('MISSING_DEPENDENCY', `Disabled module dependency: ${[...stack,id].join(' -> ')}. Enable "${id}" or disable its requester.`)
    state.set(id, 'visiting'); stack.push(id)
    for (const dependency of module.modules?.required ?? []) visit(dependency)
    // Optional dependencies are available only after every required setup completes.
    stack.pop(); state.set(id, 'done'); result.push(module)
  }
  for (const module of modules.values()) if (module.enabled !== false) visit(module.name)
  return result
}

/** Validate declarative module contributions against the final dependency-resolved schema. */
export function validateModuleContributions(modules: readonly Module[], models: ModelRegistry): void {
  for (const module of modules) {
    const ruleIds = new Set<string>()
    for (const rule of module.qualityRules ?? []) {
      if (!rule || typeof rule.id !== 'string' || !/^[a-z][a-z0-9._-]*$/.test(rule.id) || ruleIds.has(rule.id) || typeof rule.evaluate !== 'function') {
        fail('INVALID_CONFIG', `Module "${module.name}" has an invalid or duplicate content quality rule identifier.`)
      }
      ruleIds.add(rule.id)
    }
    const searchable = new Set<string>()
    for (const contribution of module.searchableFields ?? []) {
      const model = models.get(contribution.model)
      const key = `${contribution.model}`
      if (!model || searchable.has(key) || !Array.isArray(contribution.fields) || contribution.fields.length === 0) {
        fail('INVALID_CONFIG', `Module "${module.name}" has an invalid searchable field contribution for "${contribution.model}".`)
      }
      searchable.add(key)
      const seen = new Set<string>()
      for (const name of contribution.fields) {
        if (typeof name !== 'string' || seen.has(name)) {
          fail('INVALID_CONFIG', `Module "${module.name}" must declare unique search paths on "${contribution.model}".`)
        }
        seen.add(name)
      }
    }
  }
}

export function registerBuiltinFields(registry: FieldRegistry): void {
  for (const [type, dataType] of [
    ['identifier', 'string'], ['text', 'string'], ['textarea', 'string'], ['email', 'string'], ['telephone', 'string'], ['url', 'string'], ['slug', 'string'],
    ['color', 'string'], ['icon', 'string'], ['code', 'string'], ['markdown', 'string'], ['link', 'string'], ['externalReference', 'string'], ['number', 'number'], ['integer', 'number'], ['percentage', 'number'], ['slider', 'number'], ['rating', 'number'], ['bigInteger', 'bigInteger'], ['decimal', 'decimal'], ['money', 'json'], ['numberRange', 'json'], ['decimalRange', 'json'], ['checkbox', 'boolean'],
    ['select', 'string'], ['radioGroup', 'string'], ['segmentedControl', 'string'], ['buttonGroup', 'string'], ['cardSelect', 'string'], ['alignment', 'string'], ['multiSelect', 'json'], ['checkboxGroup', 'json'], ['primitiveList', 'json'], ['tags', 'json'], ['dictionary', 'json'], ['country', 'string'], ['language', 'string'], ['locale', 'string'], ['currency', 'string'], ['timezone', 'string'], ['date', 'date'], ['datetime', 'datetime'], ['time', 'string'], ['measurement', 'json'], ['duration', 'number'], ['dateRange', 'json'], ['dateTimeRange', 'json'], ['timeRange', 'json'], ['geolocation', 'json'], ['address', 'json'], ['json', 'json'], ['mediaFraming', 'json'], ['assetUsage', 'json'], ['richText', 'richText'],
    ['table', 'json'], ['group', 'group'], ['array', 'array'], ['blocks', 'blocks'], ['relationship', 'relationship'], ['userReference', 'string'], ['polymorphicRelationship', 'json'], ['union', 'json'], ['computed', 'json'], ['generated', 'json'],
  ] as const) registry.register({ type, dataType }, 'core')
}

function validateModelShape(model: Model): void {
  if (!model.id?.trim()) fail('INVALID_MODEL', 'Model id cannot be empty.')
  try { validateDocumentIdPrefix(model.idPrefix ?? defaultDocumentIdPrefix(model.id)) }
  catch { fail('INVALID_MODEL', `Model "${model.id}" has an invalid document ID prefix.`) }
  if ('rules' in model) fail('INVALID_MODEL', 'Replace model rules with validate.')
  if (model.validate !== undefined && typeof model.validate !== 'function' && (!model.validate || typeof model.validate.safeParseAsync !== 'function')) fail('INVALID_MODEL', `Model "${model.id}" validate must be a Zod schema.`)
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
  if ('publishing' in model) fail('INVALID_MODEL', 'Use lifecycle.drafts and lifecycle.revisions.')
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
  if ('upload' in model && model.upload && (model.lifecycle?.drafts || model.lifecycle?.revisions)) fail('INVALID_MODEL', `Upload collection "${model.id}" cannot enable publishing until media file reference lifecycle is supported.`)
  if ('upload' in model && model.upload && (model.localization ?? 'document') !== 'none') fail('INVALID_MODEL', `Upload collection "${model.id}" currently requires localization: "none".`)
}

function validateFields(model: Model, fields: FieldRegistry): void {
  const names = new Set<string>()
  for (const field of model.fields) {
    fields.validate(field, model.id)
    if (names.has(field.name)) fail('DUPLICATE_FIELD', `Field "${field.name}" is declared more than once on model "${model.id}".`)
    names.add(field.name)
  }
  const rootFields = new Map(model.fields.map(field => [field.name, field]))
  for (const field of model.fields) if (field.type === 'slug' && typeof field.source === 'string') {
    const source = rootFields.get(field.source)
    if (!source || fields.get(source.type)?.dataType !== 'string') fail('INVALID_FIELD', `Slug source "${field.source}" must be a sibling string field on model "${model.id}".`)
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
  const siblings = new Map(nested.map(field => [field.name, field]))
  for (const field of nested) if (field.type === 'slug') {
    const source = siblings.get(field.source)
    if (!source || registry.get(source.type)?.dataType !== 'string') fail('INVALID_FIELD', `Slug source "${field.source}" must be a sibling string field at "${path}.${field.name}".`)
  }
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
  const baseKeys = ['name', 'type', 'label', 'description', 'placeholder', 'pattern', 'prefix', 'suffix', 'required', 'nullable', 'validate', 'localized', 'defaultValue', 'defaultFrom', 'unique', 'index', 'immutable', 'access', 'trackChanges', 'encrypted', 'sensitive', 'content', 'admin']
  const specificKeys: Readonly<Record<string, readonly string[]>> = {
    text: ['trim', 'case', 'unicode', 'normalize', 'minLength', 'maxLength'],
    textarea: ['trim', 'case', 'unicode', 'normalize', 'minLength', 'maxLength', 'minRows', 'maxRows'],
    identifier: ['from', 'previousName'],
    email: ['minLength', 'maxLength'], telephone: ['minLength', 'maxLength', 'countries', 'defaultCountry', 'types', 'extension'], url: ['minLength', 'maxLength'],
    slug: ['source', 'minLength', 'maxLength'], color: ['alpha', 'palette'], code: ['language'],
    externalReference: ['allowedHosts'], computed: ['resultType', 'expression', 'precision', 'scale', 'roundingMode'], generated: ['resultType', 'expression', 'precision', 'scale', 'roundingMode'],
    number: ['min', 'max', 'step', 'precision'], integer: ['min', 'max', 'step'], percentage: ['min', 'max', 'step', 'precision'], slider: ['min', 'max', 'step'], rating: ['max'],
    select: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn'], radioGroup: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn'], segmentedControl: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn'], buttonGroup: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn'], cardSelect: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn'],
    multiSelect: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn', 'minSelections', 'maxSelections'], checkboxGroup: ['options', 'optionsFrom', 'resolveOptions', 'dependsOn', 'minSelections', 'maxSelections'],
    primitiveList: ['itemType', 'minItems', 'maxItems', 'uniqueItems'], tags: ['minItems', 'maxItems'], dictionary: ['valueType'],
    link: ['types', 'models'],
    measurement: ['unit', 'units', 'min', 'max', 'precision'],
    duration: ['min', 'max', 'unit'],
    bigInteger: ['precision', 'minValue', 'maxValue'], decimal: ['precision', 'scale', 'roundingMode', 'minValue', 'maxValue'], money: ['precision', 'scale', 'roundingMode', 'currencies'],
    numberRange: ['min', 'max'], decimalRange: ['precision', 'scale', 'roundingMode', 'minValue', 'maxValue'],
    group: ['fields'],
    array: ['fields', 'minRows', 'maxRows', 'uniqueBy'],
    blocks: ['blocks', 'minRows', 'maxRows'],
    relationship: ['relationTo', 'hasMany', 'weak', 'inverse', 'assignment', 'filter'], userReference: ['relationTo', 'hasMany', 'weak', 'inverse', 'assignment', 'filter'], polymorphicRelationship: ['targets', 'hasMany'], union: ['variants'],
    table: ['columns', 'maxColumns', 'maxRows', 'allowedColumnTypes'],
    assetUsage: ['relationTo', 'usage'],
    richText: ['editor', 'minLength', 'maxLength', 'minWords', 'maxWords', 'allowedNodes', 'allowedMarks', 'headingLevels', 'linkProtocols'],
  }
  if (field.nullable !== undefined && (typeof field.nullable !== 'boolean' ||
      !['text', 'textarea', 'number', 'integer', 'checkbox', 'decimal'].includes(field.type)))
    fail('INVALID_FIELD', 'Unsupported nullable field at ' + path + '.' + field.name)
  if (isTextField(field)) {
    if (field.trim !== undefined && typeof field.trim !== 'boolean' ||
        field.case !== undefined && !['upper', 'lower', 'preserve'].includes(field.case) ||
        field.unicode !== undefined && !['NFC', 'NFD', 'NFKC', 'NFKD'].includes(field.unicode) ||
        field.normalize !== undefined && typeof field.normalize !== 'function')
      fail('INVALID_FIELD', `Invalid text normalization at "${path}.${field.name}".`)
  }
  const allowed = new Set([...baseKeys, ...(specificKeys[field.type] ?? [])])
  for (const key of Object.keys(field)) if (!allowed.has(key) && !definition.allowedProperties?.includes(key)) unknownDeclaration('INVALID_FIELD', `Property "${key}" is not valid for field type "${field.type}" at "${path}.${field.name}".`, `${path}.${field.name}`, key, [...allowed, ...(definition.allowedProperties ?? [])])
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
  if (field.placeholder !== undefined) validateDashboardText(field.placeholder, `${path}.${field.name}.placeholder`)
  if (field.prefix !== undefined) validateDashboardText(field.prefix, `${path}.${field.name}.prefix`)
  if (field.suffix !== undefined) validateDashboardText(field.suffix, `${path}.${field.name}.suffix`)
  if (field.pattern !== undefined) {
    if (definition.dataType !== 'string') fail('INVALID_FIELD', `Pattern at "${path}.${field.name}" is only supported for string fields.`)
    if (typeof field.pattern !== 'string' || !isSafeFieldPattern(field.pattern)) fail('INVALID_FIELD', `Pattern at "${path}.${field.name}" must be a valid bounded pattern using literals, character classes, anchors, and at most one quantifier.`)
  }
  if (field.type === 'telephone') telephoneOptions(field, path + '.' + field.name)
  if (field.admin !== undefined) validateFieldAdmin(field.admin, field.type, `${path}.${field.name}.admin`)
  for (const key of ['localized', 'unique', 'index', 'immutable'] as const) if (field[key] !== undefined && typeof field[key] !== 'boolean') fail('INVALID_FIELD', `${key} at "${path}.${field.name}" must be a boolean.`)
  if (field.required !== undefined && typeof field.required !== 'boolean' && typeof field.required !== 'function')
    validateCondition(field.required, path + '.' + field.name + '.required')
  if (field.immutable !== undefined && ['computed', 'generated'].includes(field.type)) fail('INVALID_FIELD', 'Derived fields cannot be immutable.')
  if (field.unique && ['group', 'array', 'blocks'].includes(field.type)) fail('INVALID_FIELD', `unique is not supported on structural field "${path}.${field.name}".`)
  if (field.encrypted !== undefined && typeof field.encrypted !== 'boolean') fail('INVALID_FIELD', 'encrypted must be a boolean.')
  if (field.sensitive !== undefined && typeof field.sensitive !== 'boolean') fail('INVALID_FIELD', 'sensitive must be a boolean.')
  if (field.sensitive && (field.content?.public || field.trackChanges || field.defaultValue !== undefined && typeof field.defaultValue !== 'function' ||
    ['identifier', 'computed', 'generated', 'group', 'array', 'blocks', 'table', 'relationship', 'polymorphicRelationship', 'assetUsage', 'richText', 'link', 'userReference'].includes(field.type))) {
    fail('INVALID_FIELD', 'Sensitive fields require private leaf storage without tracking or literal defaults.')
  }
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
  if (field.defaultFrom !== undefined && (typeof field.defaultFrom !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.defaultFrom) || field.defaultFrom === field.name)) fail('INVALID_FIELD', `defaultFrom at "${path}.${field.name}" must name a different sibling field.`)
  if (field.type === 'slug' && (typeof field.source !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.source) || field.source === field.name)) fail('INVALID_FIELD', `Slug source at "${path}.${field.name}" must name a different sibling field.`)
  if (field.type === 'color') {
    if (field.alpha !== undefined && typeof field.alpha !== 'boolean') fail('INVALID_FIELD', `Color alpha at "${path}.${field.name}" must be a boolean.`)
    const colorPattern = field.alpha ? /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i : /^#(?:[\da-f]{3}|[\da-f]{6})$/i
    if (field.palette !== undefined && (!Array.isArray(field.palette) || field.palette.length === 0 || field.palette.some(value => typeof value !== 'string' || !colorPattern.test(value)) || new Set(field.palette).size !== field.palette.length)) fail('INVALID_FIELD', `Color palette at "${path}.${field.name}" must contain unique supported hex colors.`)
  }
  if (field.type === 'code' && field.language !== undefined && !['javascript', 'json', 'text'].includes(field.language)) fail('INVALID_FIELD', `Code language at "${path}.${field.name}" is unsupported.`)
  if ('step' in field && field.step !== undefined && (!Number.isFinite(field.step) || field.step <= 0)) fail('INVALID_FIELD', `step at "${path}.${field.name}" must be a positive finite number.`)
  if ('precision' in field && field.precision !== undefined && (field.type === 'number' || field.type === 'percentage') && (!Number.isInteger(field.precision) || field.precision < 0 || field.precision > 12)) fail('INVALID_FIELD', `precision at "${path}.${field.name}" must be an integer from 0 to 12.`)
  if (field.type === 'percentage' && ((field.min ?? 0) < 0 || (field.max ?? 100) > 100)) fail('INVALID_FIELD', `percentage at "${path}.${field.name}" must stay within 0 and 100.`)
  if (field.type === 'rating' && ((field.max ?? 5) < 1 || (field.max ?? 5) > 10 || !Number.isInteger(field.max ?? 5))) fail('INVALID_FIELD', `rating max at "${path}.${field.name}" must be an integer from 1 to 10.`)
  if (field.type === 'slider' && (field.min === undefined || field.max === undefined)) fail('INVALID_FIELD', `slider at "${path}.${field.name}" must define min and max.`)
  if (field.type === 'alignment' && field.defaultValue !== undefined && typeof field.defaultValue !== 'function' && !['left', 'center', 'right', 'justify'].includes(field.defaultValue as string)) fail('INVALID_FIELD', `alignment default at "${path}.${field.name}" must be left, center, right, or justify.`)
  if (field.type === 'primitiveList' && (typeof field.itemType !== 'string' || !['string', 'number', 'boolean'].includes(field.itemType))) fail('INVALID_FIELD', `itemType at "${path}.${field.name}" is unsupported.`)
  if (field.type === 'dictionary' && (typeof field.valueType !== 'string' || !['string', 'number', 'boolean'].includes(field.valueType))) fail('INVALID_FIELD', `valueType at "${path}.${field.name}" is unsupported.`)
  if (field.type === 'duration') {
    if (field.unit !== undefined && !['seconds', 'minutes', 'hours'].includes(field.unit)) fail('INVALID_FIELD', `duration unit at "${path}.${field.name}" is unsupported.`)
    if (field.min !== undefined && (!Number.isSafeInteger(field.min) || field.min < 0) || field.max !== undefined && (!Number.isSafeInteger(field.max) || field.max < 0)) fail('INVALID_FIELD', `duration bounds at "${path}.${field.name}" must be non-negative integer seconds.`)
  }
  if (field.type === 'bigInteger' || field.type === 'decimal' || field.type === 'money' || field.type === 'decimalRange') {
    const precision = field.precision ?? (field.type === 'bigInteger' ? 1000 : 38)
    const scale = field.type === 'bigInteger' ? 0 : ('scale' in field ? field.scale : undefined) ?? (field.type === 'money' ? 2 : 18)
    if (!Number.isInteger(precision) || precision < 1 || precision > 1000 || !Number.isInteger(scale) || scale < 0 || scale > precision) fail('INVALID_FIELD', `Precision and scale at "${path}.${field.name}" must satisfy 1 <= precision <= 1000 and 0 <= scale <= precision.`)
    if ('roundingMode' in field && field.roundingMode !== undefined && !['reject', 'half-up', 'half-even', 'toward-zero'].includes(field.roundingMode)) fail('INVALID_FIELD', `roundingMode at "${path}.${field.name}" is unsupported.`)
  }
  if (field.type === 'bigInteger') {
    const precision = field.precision ?? 1000
    for (const bound of [field.minValue, field.maxValue]) if (bound !== undefined && (typeof bound !== 'string' || !/^-?\d+$/.test(bound) || bound.replace(/^-/, '').length > precision)) fail('INVALID_FIELD', `BigInteger bounds at "${path}.${field.name}" must be strings within precision.`)
  }
  if (field.type === 'decimal' || field.type === 'decimalRange') {
    const precision = field.precision ?? 38, scale = field.scale ?? 18
    for (const bound of [field.minValue, field.maxValue]) if (bound !== undefined && (typeof bound !== 'string' || normalizeDecimal(bound, precision, scale, 'reject') === undefined)) fail('INVALID_FIELD', `Decimal bounds at "${path}.${field.name}" exceed configured precision or scale.`)
    if (field.minValue !== undefined && field.maxValue !== undefined && compareDecimals(field.minValue, field.maxValue) === 1) fail('INVALID_FIELD', `Minimum exceeds maximum at "${path}.${field.name}".`)
  }
  if (field.type === 'money' && field.currencies !== undefined && (!Array.isArray(field.currencies) || field.currencies.length === 0 || field.currencies.some(code => typeof code !== 'string' || !/^[A-Z]{3}$/.test(code)) || new Set(field.currencies).size !== field.currencies.length)) fail('INVALID_FIELD', `currencies at "${path}.${field.name}" must contain unique uppercase currency codes.`)
  if (field.type === 'primitiveList' || field.type === 'tags') {
    const minItems = field.minItems ?? 0
    const maxItems = field.maxItems ?? 1000
    if (!Number.isInteger(minItems) || minItems < 0 || !Number.isInteger(maxItems) || maxItems < 1 || minItems > maxItems || maxItems > 1000) fail('INVALID_FIELD', `List item bounds at "${path}.${field.name}" must be integers with 0 <= minItems <= maxItems <= 1000.`)
    if (field.type === 'primitiveList' && field.uniqueItems !== undefined && typeof field.uniqueItems !== 'boolean') fail('INVALID_FIELD', `uniqueItems at "${path}.${field.name}" must be a boolean.`)
  }
  const minimum = 'min' in field ? field.min : 'minLength' in field ? field.minLength : 'minRows' in field ? field.minRows : undefined
  const maximum = 'max' in field ? field.max : 'maxLength' in field ? field.maxLength : 'maxRows' in field ? field.maxRows : undefined
  const numericLimit = ['measurement', 'number', 'integer', 'percentage', 'slider', 'rating', 'numberRange'].includes(field.type)
  for (const [key, value] of [['minimum', minimum], ['maximum', maximum]] as const) if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || (!numericLimit && (!Number.isInteger(value) || value < 0)))) fail('INVALID_FIELD', `${key} at "${path}.${field.name}" must be ${numericLimit ? 'a finite number' : 'a non-negative integer'}.`)
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) fail('INVALID_FIELD', `Minimum exceeds maximum at "${path}.${field.name}".`)
  if (typeof field.defaultValue === 'number' && (minimum !== undefined && field.defaultValue < minimum || maximum !== undefined && field.defaultValue > maximum || field.type === 'integer' && !Number.isSafeInteger(field.defaultValue) || field.type === 'percentage' && (field.defaultValue < 0 || field.defaultValue > 100) || field.type === 'rating' && (!Number.isInteger(field.defaultValue) || field.defaultValue < 0 || field.defaultValue > (field.max ?? 5)))) fail('INVALID_FIELD', `Numeric defaultValue is outside the configured range at "${path}.${field.name}".`)
  if (isSelectField(field) && field.resolveOptions !== undefined) {
    const dependencies = field.dependsOn ?? []
    if (typeof field.resolveOptions !== 'function' || field.options !== undefined || field.optionsFrom !== undefined ||
        !Array.isArray(dependencies) || dependencies.length > 16 || dependencies.length !== new Set(dependencies).size ||
        dependencies.some(key => typeof key !== 'string' || !key || key.length > 250))
      fail('INVALID_FIELD', 'Invalid contextual option source or dependencies at ' + path + '.' + field.name)
  } else if (isSelectField(field)) {
    if ('dependsOn' in field) fail('INVALID_FIELD', 'dependsOn requires contextual options.')
    const optionValues = new Set<string>()
    const optionSets = [field.options, ...Object.values(field.optionsFrom?.choices ?? {})].filter((options): options is readonly import('./types.js').SelectOption[] => Array.isArray(options))
    if (!optionSets.length || !optionSets.some(options => options.length > 0) || field.optionsFrom && (Object.keys(field.optionsFrom).some(key => key !== 'field' && key !== 'choices') || typeof field.optionsFrom.field !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.optionsFrom.field) || !isObject(field.optionsFrom.choices) || Object.keys(field.optionsFrom.choices).length === 0 || Object.keys(field.optionsFrom.choices).length > 256 || Object.entries(field.optionsFrom.choices).some(([key, options]) => !key || key.length > 128 || !Array.isArray(options)))) fail('INVALID_FIELD', `Choice field "${path}.${field.name}" needs static options or a bounded sibling option source.`)
    for (const options of optionSets) {
      if (options.length === 0 || options.length > 1000) fail('INVALID_FIELD', `Choice options at "${path}.${field.name}" must contain between 1 and 1000 items.`)
      const localValues = new Set<string>()
      for (const option of options) {
        if (typeof option !== 'object' || option === null || typeof option.value !== 'string' || typeof option.label === 'string' && !option.label.trim() || !option.value.trim() || localValues.has(option.value)) fail('INVALID_FIELD', `Select options at "${path}.${field.name}" need non-empty labels and unique non-empty values.`)
        validateDashboardText(option.label, `${path}.${field.name}.options.${option.value}`)
        optionValues.add(option.value)
        localValues.add(option.value)
      }
    }
    if ((field.type === 'multiSelect' || field.type === 'checkboxGroup') && field.defaultValue != null && typeof field.defaultValue !== 'function' &&
        (!Array.isArray(field.defaultValue) || new Set(field.defaultValue).size !== field.defaultValue.length)) {
      fail('INVALID_FIELD', `Default choices at "${path}.${field.name}" must be a list of unique values.`)
    }
    if (typeof field.defaultValue === 'string' && !optionValues.has(field.defaultValue)) fail('INVALID_FIELD', `Default value is not a choice option at "${path}.${field.name}".`)
    if (Array.isArray(field.defaultValue) && field.defaultValue.some(value => typeof value !== 'string' || !optionValues.has(value))) fail('INVALID_FIELD', `Default value contains an unavailable choice at "${path}.${field.name}".`)
    if (Array.isArray(field.defaultValue) && ('minSelections' in field && field.minSelections !== undefined && field.defaultValue.length < field.minSelections || 'maxSelections' in field && field.maxSelections !== undefined && field.defaultValue.length > field.maxSelections)) fail('INVALID_FIELD', `Default selection count is outside the configured limits at "${path}.${field.name}".`)
  }
  if (isSelectField(field)) {
    if ('minSelections' in field && field.minSelections !== undefined && (!Number.isInteger(field.minSelections) || field.minSelections < 0) || 'maxSelections' in field && field.maxSelections !== undefined && (!Number.isInteger(field.maxSelections) || field.maxSelections < 1)) fail('INVALID_FIELD', `Selection limits at "${path}.${field.name}" must be non-negative integers.`)
    if ('minSelections' in field && 'maxSelections' in field && field.minSelections !== undefined && field.maxSelections !== undefined && field.minSelections > field.maxSelections) fail('INVALID_FIELD', `minSelections exceeds maxSelections at "${path}.${field.name}".`)
  }
  if (field.type === 'userReference' && !('relationTo' in field) && (field.hasMany || field.inverse || field.assignment || field.filter)) {
    fail('INVALID_FIELD', `Native user references at "${path}.${field.name}" are single identity references.`)
  }
  if (isRelationshipField(field) || field.type === 'userReference' && 'relationTo' in field) {
    if (typeof field.relationTo !== 'string' || !field.relationTo.trim()) fail('INVALID_FIELD', `relationTo at "${path}.${field.name}" cannot be empty.`)
    if (field.hasMany !== undefined && typeof field.hasMany !== 'boolean') fail('INVALID_FIELD', `hasMany at "${path}.${field.name}" must be a boolean.`)
    if (field.hasMany && field.unique) fail('INVALID_FIELD', `A hasMany relationship cannot be unique at "${path}.${field.name}".`)
    if (field.inverse !== undefined && (typeof field.inverse !== 'string' || !/^[a-z][a-zA-Z0-9_]*$/.test(field.inverse))) fail('INVALID_FIELD', `inverse at "${path}.${field.name}" must be a field name.`)
    if (field.assignment !== undefined && (field.assignment !== 'non-overlapping' || field.hasMany !== true)) fail('INVALID_FIELD', `assignment at "${path}.${field.name}" only supports "non-overlapping" on hasMany relationships.`)
    if (field.filter !== undefined && (!isObject(field.filter) || Object.keys(field.filter).some(key => key !== 'sourceField' && key !== 'targetField') || typeof field.filter.sourceField !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.filter.sourceField) || typeof field.filter.targetField !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(field.filter.targetField))) fail('INVALID_FIELD', `Relationship filter at "${path}.${field.name}" must name root scalar fields on the source and target models.`)
  }
  if (field.type === 'polymorphicRelationship' && (!Array.isArray(field.targets) || field.targets.length === 0 || field.targets.length > 32 || field.targets.some(target => typeof target !== 'string' || !/^[a-z][a-zA-Z0-9_-]*$/.test(target)) || new Set(field.targets).size !== field.targets.length || field.hasMany !== undefined && typeof field.hasMany !== 'boolean')) fail('INVALID_FIELD', `Polymorphic relationship targets at "${path}.${field.name}" must be a non-empty list of unique model IDs.`)
  if (field.type === 'union' && (!Array.isArray(field.variants) || field.variants.length < 2 || field.variants.length > 32 || field.variants.some(variant => !isObject(variant) || Object.keys(variant).some(key => !['id', 'label', 'valueType'].includes(key)) || typeof variant.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(variant.id) || !['string', 'number', 'boolean'].includes(String(variant.valueType))) || new Set(field.variants.map(variant => variant.id)).size !== field.variants.length)) fail('INVALID_FIELD', `Union variants at "${path}.${field.name}" must contain 2 to 32 uniquely named primitive alternatives.`)
  if (field.type === 'union') for (const variant of field.variants ?? []) validateDashboardText(variant.label, `${path}.${field.name}.variants.${variant.id}.label`)
  if (field.type === 'externalReference' && field.allowedHosts !== undefined && (!Array.isArray(field.allowedHosts) || field.allowedHosts.length > 100 || field.allowedHosts.some(host => typeof host !== 'string' || host.length > 253 || host !== host.toLowerCase() || host.includes('/') || host.includes(':') || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/.test(host)) || new Set(field.allowedHosts).size !== field.allowedHosts.length)) fail('INVALID_FIELD', `allowedHosts at "${path}.${field.name}" must contain unique lowercase host names.`)
  if ((field.type === 'computed' || field.type === 'generated') && (field.defaultValue !== undefined || !['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime', 'money', 'json'].includes(String(field.resultType)) || !isObject(field.expression))) fail('INVALID_FIELD', `Computed field "${path}.${field.name}" needs a valid resultType and declarative expression and cannot have a defaultValue.`)
  if ((field.type === 'computed' || field.type === 'generated') && ['bigInteger', 'decimal', 'money'].includes(String(field.resultType))) {
    const precision = field.precision ?? (field.resultType === 'bigInteger' ? 1000 : 38)
    const scale = field.resultType === 'bigInteger' ? field.scale ?? 0 : field.scale ?? (field.resultType === 'money' ? 2 : 18)
    if (!Number.isInteger(precision) || precision < 1 || precision > 1000 || !Number.isInteger(scale) || scale < 0 || scale > precision || field.resultType === 'bigInteger' && scale !== 0) fail('INVALID_FIELD', `Computed precision and scale at "${path}.${field.name}" are invalid.`)
    if (field.roundingMode !== undefined && !['reject', 'half-up', 'half-even', 'toward-zero'].includes(field.roundingMode)) fail('INVALID_FIELD', `Computed roundingMode at "${path}.${field.name}" is unsupported.`)
  }
  if (field.defaultValue !== undefined && typeof field.defaultValue !== 'function') validateDefault(field.defaultValue, definition.dataType, field, path)
  if (field.type === 'bigInteger' && typeof field.defaultValue === 'string' && !normalizeBigInteger(field.defaultValue, field.precision ?? 1000)) fail('INVALID_FIELD', `BigInteger default at "${path}.${field.name}" exceeds its precision.`)
  if ((field.type === 'decimal' || field.type === 'decimalRange') && typeof field.defaultValue === 'string' && !normalizeDecimal(field.defaultValue, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject')) fail('INVALID_FIELD', `Decimal default at "${path}.${field.name}" is invalid for its precision, scale, or rounding mode.`)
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
  if (typeof column.defaultValue === 'function') fail('INVALID_FIELD', `Table column defaults must be static at ${path}.${column.name}.`)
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
  for (const key of Object.keys(value)) if (!(fieldType === 'telephone' && ['preferredCountries', 'showFlags', 'format'].includes(key)) && !['order', 'section', 'condition', 'conditionDescription', 'currency', 'readOnly', 'hidden', 'translate'].includes(key)) {
    fail('INVALID_FIELD', `Admin presentation option "${key}" is not supported at "${path}".`)
  }
  if (value.currency !== undefined && (fieldType !== 'number' || typeof value.currency !== 'string' || !/^[A-Za-z]{3}$/.test(value.currency))) {
    fail('INVALID_FIELD', `Admin currency at "${path}.currency" requires a number field and a three-letter currency code.`)
  }
  if (value.readOnly !== undefined && typeof value.readOnly !== 'boolean') validateCondition(value.readOnly, path + '.readOnly')
  for (const key of ['hidden', 'translate'] as const) if (value[key] !== undefined && typeof value[key] !== 'boolean') fail('INVALID_FIELD', `${key} at "${path}.${key}" must be a boolean.`)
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
  if (value.condition !== undefined) validateCondition(value.condition, path + '.condition')
}

function validateCondition(input: unknown, path: string, depth = 0, budget = { left: 128 }): void {
  if (!isObject(input) || depth > 12 || --budget.left < 0) fail('INVALID_FIELD', `Invalid or excessive condition at "${path}".`)
  const keys = Object.keys(input)
  if (keys.length === 1 && ('and' in input || 'or' in input || 'not' in input)) {
    const children = 'not' in input ? [input.not] : 'and' in input ? input.and : input.or
    if (!Array.isArray(children) || !children.length) fail('INVALID_FIELD', `Empty condition at "${path}".`)
    for (const child of children) validateCondition(child, path, depth + 1, budget)
    return
  }
  if (typeof input.field !== 'string' || !/^(?:\$root\.)?[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(input.field))
    fail('INVALID_FIELD', `Condition at "${path}.field" must name a field path.`)
  const operator = keys.find(key => key !== 'field')
  if (keys.length !== 2 || !operator) fail('INVALID_FIELD', `Condition at "${path}" must define exactly one comparison operator.`)
  const value = input[operator]
  switch (operator) {
    case 'equals': case 'notEquals': if (isJsonValue(value)) return; break
    case 'in': case 'notIn': if (Array.isArray(value) && value.length && value.every(item => isJsonValue(item))) return; break
    case 'contains': if (typeof value === 'string') return; break
    case 'exists': if (typeof value === 'boolean') return; break
    case 'greaterThan': case 'greaterThanOrEqual': case 'lessThan': case 'lessThanOrEqual': if (Number.isFinite(value)) return; break
  }
  fail('INVALID_FIELD', `Invalid condition operator or operand at "${path}.${operator}".`)
}

export function isJsonValue(value: unknown, active = new Set<object>()): value is import('./types.js').JsonValue {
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
  const matches = dataType === 'string' || dataType === 'bigInteger' || dataType === 'decimal' || dataType === 'date' || dataType === 'datetime' ? typeof value === 'string'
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
  if (field.type === 'date' && typeof value === 'string' && !validDate(value)) fail('INVALID_FIELD', `date defaultValue at "${path}.${field.name}" must be a valid YYYY-MM-DD date.`)
  if (field.type === 'datetime' && typeof value === 'string' && !validDateTime(value)) fail('INVALID_FIELD', `datetime defaultValue at "${path}.${field.name}" must be an ISO date-time with a timezone.`)
}

function isObject(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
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
  if (isSelectField(field)) return { ...field, ...contentProperty, ...adminProperty, ...(field.options ? { options: field.options.map(option => ({ ...option })) } : {}), ...(field.optionsFrom ? { optionsFrom: cloneOptionsFrom(field.optionsFrom) } : {}) }
  if (field.type === 'color') return { ...field, ...contentProperty, ...adminProperty, ...(field.palette ? { palette: [...field.palette] } : {}) }
  return { ...field, ...contentProperty, ...adminProperty }
}

function isGroupField(field: Field): field is GroupField { return field.type === 'group' && 'fields' in field }
function isArrayField(field: Field): field is ArrayField { return field.type === 'array' && 'fields' in field }
function isBlocksField(field: Field): field is BlocksField { return field.type === 'blocks' && 'blocks' in field }
function isSelectField(field: Field): field is SelectField | import('./types.js').RadioGroupField | import('./types.js').SegmentedControlField | import('./types.js').ButtonGroupField | import('./types.js').CardSelectField | import('./types.js').MultiSelectField { return ['select', 'radioGroup', 'segmentedControl', 'buttonGroup', 'cardSelect', 'multiSelect', 'checkboxGroup'].includes(field.type) }
function cloneOptionsFrom(value: import('./types.js').DynamicOptionsSource): import('./types.js').DynamicOptionsSource {
  return { field: value.field, choices: Object.fromEntries(Object.entries(value.choices).map(([key, options]) => [key, options.map(option => ({ ...option }))])) }
}
function isRelationshipField(field: Field): field is RelationshipField | import('./types.js').UserReferenceField { return (field.type === 'relationship' || field.type === 'userReference') && 'relationTo' in field }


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
    ...(module.modules ? { modules: structuredClone(module.modules) } : {}),
    ...(module.setup ? { setup: module.setup } : {}),
    ...(module.models ? { models: module.models.map(cloneModel) } : {}),
    ...(module.fields ? { fields: module.fields.map(field => ({ ...field })) } : {}),
    ...(module.extensions ? { extensions: module.extensions.map(extension => ({ model: extension.model, fields: extension.fields.map(cloneField) })) } : {}),
    ...(module.blocks ? { blocks: module.blocks.map(cloneBlock) } : {}),
    ...(module.searchableFields ? { searchableFields: module.searchableFields.map(item => ({ model: item.model, fields: [...item.fields] })) } : {}),
    ...(module.qualityRules ? { qualityRules: module.qualityRules.map(rule => ({ ...rule })) } : {}),
    ...(module.permissions ? { permissions: structuredClone(module.permissions) } : {}),
    ...(module.notificationOverrides ? { notificationOverrides: [...module.notificationOverrides] } : {}),
    ...(module.notificationChannels ? { notificationChannels: [...module.notificationChannels] } : {}),
    ...(module.notifications ? { notifications: module.notifications.map(definition => {
      if (!Array.isArray(definition?.channels))
        fail('INVALID_CONFIG', `Module "${module.name}" notification channels must be an array.`)
      return { ...definition, channels: [...definition.channels] }
    }) } : {}),
    ...(module.operations ? { operations: [...module.operations] } : {}),
    ...(module.hooks ? { hooks: module.hooks.map(hook => ({ ...hook })) } : {}),
    ...(module.workflows ? { workflows: [...module.workflows] } : {}),
    ...(module.jobs ? { jobs: [...module.jobs] } : {}),
    ...(module.subscriptions ? { subscriptions: [...module.subscriptions] } : {}),
    ...(module.events ? { events: [...module.events] } : {}),
  }
}

export function validateConfig(config: AppDefinition): void {
  if (!config || !Array.isArray(config.models)) fail('INVALID_CONFIG', 'AppConfig must include a models array.')
  const misplacedProvider = ['cache', 'email', 'storage', 'defaultStorage', 'uploadTransport', 'serverMediaProcessor'].find(key => Object.hasOwn(config, key))
  if (misplacedProvider) fail('INVALID_CONFIG', 'Configure provider selections under AppConfig.providers.')
  if (config.providers !== undefined && (!isObject(config.providers) ||
      Object.keys(config.providers).some(key => !['email', 'storage', 'translation', 'upload', 'cache', 'queue'].includes(key)))) {
    fail('INVALID_CONFIG', 'AppConfig.providers accepts email, storage, translation, upload, cache, and queue.')
  }
  if (config.translation && (Object.hasOwn(config.translation, 'provider') || Object.hasOwn(config.translation, 'adapter'))) {
    fail('INVALID_CONFIG', 'Select the translation adapter through AppConfig.providers.translation.')
  }
  paginationLimits(config.pagination)
  if (config.contentAPI !== undefined) {
    const options = config.contentAPI
    checkKeys(options, 'contentAPI', {
      anonymous: true, cursorSecret: true, publicMediaUrl: true, publicMediaCollections: true, redirectsPublic: true,
    })
    if (options.anonymous !== undefined && typeof options.anonymous !== 'boolean') {
      fail('INVALID_CONFIG', 'contentAPI.anonymous must be a boolean.')
    }
    if (options.cursorSecret !== undefined && (typeof options.cursorSecret !== 'string' || new TextEncoder().encode(options.cursorSecret).byteLength < 32) ||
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

function isSafeFieldPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 256) return false
  let index = pattern.startsWith('^') ? 1 : 0
  const end = pattern.endsWith('$') && !pattern.endsWith('\\$') ? pattern.length - 1 : pattern.length
  let quantified = false
  while (index < end) {
    const character = pattern[index++]!
    if (character === '[') {
      const start = index
      if (pattern[index] === '^') index++
      while (index < end && pattern[index] !== ']') {
        if (pattern[index] === '[' || pattern[index] === '\\') return false
        index++
      }
      if (index >= end || index === start || pattern[index - 1] === '^') return false
      index++
    } else if (character === '\\') {
      const escaped = pattern[index++]
      if (!escaped || /[0-9]/.test(escaped) || !/[dDsSwWbB.^$*+?{}[\]\\-]/.test(escaped)) return false
    } else if (!/[A-Za-z0-9 _.,:/@!#%&'"=;~-]/.test(character) && character !== '.') return false
    const next = pattern[index]
    if (next === '*' || next === '+' || next === '?') {
      if (quantified) return false
      quantified = true
      index++
    } else if (next === '{') {
      const match = /^\{(\d+)(?:,(\d*)?)?\}/.exec(pattern.slice(index, end))
      if (!match || quantified || Number(match[1]) > 4096 || match[2] !== undefined && match[2] !== '' && Number(match[2]) > 4096 || match[2] !== undefined && Number(match[2] || match[1]) < Number(match[1])) return false
      quantified = true
      index += match[0].length
    }
  }
  try { new RegExp(pattern); return true } catch { return false }
}
