import type { Operation, OperationResult } from '../application/instance.js'
import type { ZodObject, input, output } from 'zod'
import type { Module as ModuleContract, ModuleServiceContext } from './types.js'
import { normalizeFields, type BlockInput, type FieldMap, type NamedFields } from './declarations.js'
import { ConfigurationError } from '../errors.js'

type DescriptorOperation = NonNullable<ModuleContract['operations']>[number]
type PublicMethods<A> = { readonly [K in keyof A]: A[K] extends Operation<infer I, infer O, infer R, unknown>
  ? (input: unknown extends R ? I : R, options?: { readonly idempotencyKey?: string; readonly locale?: string }) => Promise<OperationResult<A[K], O>>
  : OmitThisParameter<A[K]> }

const brand = Symbol.for('aonida.module.v1')
type Schema = ZodObject | undefined
type Options<S extends Schema> = S extends ZodObject ? output<S> : object
type Input<S extends Schema> = S extends ZodObject ? input<S> : object
type Base = Omit<
  ModuleContract,
  'options' | 'enabled' | 'services' | 'setup' | '__requiresConfiguration' | 'blocks' | 'extensions'
> & {
  readonly blocks?: readonly BlockInput[]
  readonly extensions?: readonly { readonly model: string; readonly fields: FieldMap }[]
}
type Contribution<T> = T extends { readonly fields: infer F extends FieldMap }
  ? Omit<T, 'fields'> & { readonly fields: NamedFields<F> }
  : never
type Contributions<T> = T extends readonly (infer Entry)[] ? readonly Contribution<Entry>[] : never
type Descriptor<D> = {
  [K in keyof D as K extends keyof Base ? K : never]: K extends 'blocks' | 'extensions'
    ? Contributions<D[K]>
    : D[K]
}
type Edges = NonNullable<ModuleContract['modules']>
type Context<S extends Schema, M extends Edges> = ModuleServiceContext<
  Readonly<Options<S>>,
  {
    [K in NonNullable<M['required'] | M['optional']>[number]]: unknown
  }
>
export type ModuleAPIOf<D> = D extends { readonly enabled: false } ? never
  : D extends { readonly services: infer F } ? F : object

type Registered<D, F> = D & { readonly services: Readonly<PublicMethods<F>> }
type Callable<D, S extends Schema, F> = {
  readonly descriptor: Readonly<Registered<D, F>>
  (options: { enabled: false }): Registered<D, F> & { readonly enabled: false }
  (options: Input<S> & { enabled?: boolean }): Registered<D, F>
} & ({} extends Input<S>
  ? Registered<D, F> & (() => Registered<D, F>)
  : { readonly __requiresConfiguration: true })

export function Module<
  const N extends string,
  const D extends Base,
  const M extends Edges = {},
  S extends Schema = undefined,
  const F extends Record<string, ((...args: never[]) => unknown) | DescriptorOperation> = {},
>(
  definition: D &
    Record<Exclude<keyof D, keyof Base | 'options' | 'services' | 'setup'>, never> & {
      name: N
      modules?: M
      options?: S
      services?: F & ThisType<Context<S, M>>
      setup?: (context: Context<S, M>) => ReturnType<NonNullable<ModuleContract['setup']>>
    },
): Callable<Descriptor<D> & { readonly name: N }, S, F>
export function Module(definition: Base & { options?: ZodObject; services?: object; setup?: unknown }): unknown {
  return declareModule(definition)
}

export function validModuleName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    (name === 'content-transfer' || /^[a-z][a-zA-Z0-9]*$/.test(name)) &&
    !(name in Function.prototype) && name !== 'descriptor' &&
    name !== 'prototype' &&
    name !== 'then'
  )
}

function immutable(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol')
      throw new ConfigurationError('Module options must contain data only.')
    return value
  }
  if (Array.isArray(value)) return Object.freeze(value.map(immutable))
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    throw new ConfigurationError('Module options must be plain data.')
  return Object.freeze(
    Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (['__proto__', 'prototype', 'constructor'].includes(key))
          throw new ConfigurationError('Reserved module option key.')
        return [key, immutable(item)]
      }),
    ),
  )
}

export function moduleMetadata(module: Pick<ModuleContract, 'name' | 'title' | 'description' | 'version' | 'license' | 'author'>) {
  const values: Record<string, unknown> = {}
  for (const key of ['title', 'description', 'version', 'license', 'author'] as const) {
    const value = module[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value))
      throw new ConfigurationError(`Invalid module metadata at ${module.name}.${key}.`)
    values[key] = value.trim()
  }
  return values
}

export function validMethods(api: object, operations = false) {
  return [null, Object.prototype].includes(Object.getPrototypeOf(api)) &&
    Reflect.ownKeys(api).every(key => {
      const field = Object.getOwnPropertyDescriptor(api, key)!
      return validModuleName(key) && field.enumerable && (typeof field.value === 'function' ||
        operations && field.value && typeof field.value === 'object' &&
        ['query', 'mutation'].includes(Object.getOwnPropertyDescriptor(field.value, 'kind')?.value))
    })
}

// Snapshot author-owned data without cloning schema instances or opaque operation identities.
function snapshot(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(snapshot))
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item)])))
}

function declareModule(source: Base & { options?: ZodObject; services?: object; setup?: unknown }) {
  if (
    !source ||
    !validModuleName(source.name) ||
    source.name === 'content-transfer' ||
    source.name === 'redirects' ||
    ['id', 'dependencies', 'requires', 'optionalRequires', 'enabled'].some((key) => key in source)
  )
    throw new TypeError(
      'Use a non-reserved camelCase module name and modules.required or modules.optional.',
    )
  const { options: schema, blocks, extensions, services = {}, ...definition } = source
  if ('api' in source || !services || typeof services !== 'object' || !validMethods(services, true))
    throw new ConfigurationError('Declare module services as a record of functions or operations.')
  const methods: Record<string, (...args: never[]) => unknown> = {}
  const operations = [...definition.operations ?? []]
  const occupied = new Set(operations.map(operation => operation.name))
  const seen = new Set<DescriptorOperation>()
  for (const [key, value] of Object.entries(services as Record<string, DescriptorOperation | ((...args: never[]) => unknown)>)) {
    const name = source.name + '.' + key
    if (occupied.has(name)) throw new ConfigurationError('Duplicate module method ' + name)
    if (typeof value === 'function') { methods[key] = value; continue }
    if (seen.has(value)) throw new ConfigurationError('Register each operation under a single API key.')
    seen.add(value)
    if (value.name && value.name !== name)
      throw new ConfigurationError('Operation identity must match ' + name)
    operations.push(value.name ? value : Object.freeze({ ...value, name }))
    methods[key] = function (this: ModuleServiceContext, input: unknown, options?: { idempotencyKey?: string; locale?: string }) {
      return this.app.api.execute(name, input, options)
    }
  }
  const rest = {
    ...definition,
    ...(operations.length && { operations }),
    services: Object.freeze(methods),
    ...(definition.permissions && { permissions: immutable(definition.permissions) }),
    ...(blocks && { blocks: blocks.map(block => ({ ...block, fields: normalizeFields(block.fields, block.id) })) }),
    ...(extensions && { extensions: extensions.map(extension => ({
      ...extension, fields: normalizeFields(extension.fields, extension.model),
    })) }),
  }
  if (
    schema !== undefined &&
    (!schema?.shape || typeof schema.safeParse !== 'function' || 'enabled' in schema.shape)
  )
    throw new ConfigurationError(
      `Module "${source.name}" needs a Zod object without the reserved enabled property.`,
    )
  const descriptor = Object.freeze({
    ...rest,
    ...moduleMetadata(rest),
    ...(rest.modules && { modules: immutable(rest.modules) }),
    ...Object.fromEntries(
      Object.entries(rest)
        .filter(([, v]) => Array.isArray(v))
        .map(([k, v]) => [k, ['models', 'blocks', 'extensions', 'hooks', 'searchableFields'].includes(k)
          ? snapshot(v) : Object.freeze([...(v as unknown[])])]),
    ),
  })
  const name = source.name
  const configure = (raw: Record<string, unknown> = {}) => {
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      Object.getPrototypeOf(raw) !== Object.prototype ||
      ('enabled' in raw && typeof raw.enabled !== 'boolean')
    )
      throw new ConfigurationError(
        `Invalid configuration for module "${name}". Use a boolean enabled flag.`,
      )
    const { enabled = true, ...values } = raw
    if (Object.keys(values).some((key) => !schema || !Object.hasOwn(schema.shape, key)))
      throw new ConfigurationError(
        `Unknown option for module "${name}". Check the declared options.`,
      )
    let options: unknown = {}
    if (enabled && schema) {
      let result
      try {
        result = schema.safeParse(immutable(values))
      } catch {
        throw new ConfigurationError(`Module "${name}" needs synchronous option validation.`)
      }
      if (!result.success) {
        const key = result.error.issues[0]?.path[0]
        const path = typeof key === 'string' && Object.hasOwn(schema.shape, key) ? '.' + key : ''
        throw new ConfigurationError(
          `Invalid configuration at modules.${name}.options${path}. Check required options and types.`,
        )
      }
      options = result.data
    }
    return Object.freeze({ ...descriptor, enabled, options: immutable(options) })
  }
  // Keep the declarative contributions readable without invoking the configuration factory.
  // Define name explicitly because JavaScript function names are non-writable.
  for (const [key, value] of Object.entries(descriptor)) {
    if (
      [
        'prototype',
        'length',
        'caller',
        'arguments',
        'descriptor',
        '__proto__',
        'constructor',
      ].includes(key) || key !== 'name' && key in Function.prototype
    )
      throw new ConfigurationError('Invalid module descriptor property.')
    Object.defineProperty(configure, key, { value, enumerable: true })
  }
  Object.defineProperties(configure, {
    descriptor: { value: descriptor },
    [brand]: { value: configure },
  })
  return Object.freeze(configure)
}

export function normalizeModule(module: ModuleContract): ModuleContract {
  if (typeof module !== 'function') return module
  if (!Object.hasOwn(module, brand) || Reflect.get(module, brand) !== module)
    throw new ConfigurationError('Register a module created by Module().')
  return (module as () => ModuleContract)()
}
