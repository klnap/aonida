import { moduleAddition, type ModuleAddition, type ExtensionPoints, type Additions, type Contributions as PointValues } from './module-extensions.js'
import { snapshot } from './snapshot.js'
import type { Operation, OperationResult } from '../application/instance.js'
import type { ZodObject, input, output } from 'zod'
import type { ModelAddition, Module as ModuleContract, ModuleServiceContext } from './types.js'
import { normalizeFields, type BlockInput, type FieldMap, type NamedFields } from './declarations.js'
import { ConfigurationError } from '../errors.js'

type DescriptorOperation = NonNullable<ModuleContract['operations']>[number]
type PublicMethods<A> = { readonly [K in keyof A]: A[K] extends Operation<infer I, infer O, infer R, unknown>
  ? (input: unknown extends R ? I : R, options?: { readonly idempotencyKey?: string; readonly locale?: string }) => Promise<OperationResult<A[K], O>>
  : A[K] }

// Keep static keys on the generated factory, including across module copies.
// User-supplied factories remain opaque until their own application starts.
const publicKeys = Symbol.for('aonida.module.api.keys.v1')
export function declaredMethods(factory: NonNullable<ModuleContract['api']>): readonly string[] | undefined {
  return Object.getOwnPropertyDescriptor(factory, publicKeys)?.value
}

const brand = Symbol.for('aonida.module.v1')
type Schema = ZodObject | undefined
type Options<S extends Schema> = S extends ZodObject ? output<S> : object
type Input<S extends Schema> = S extends ZodObject ? input<S> : object
type Base = Omit<
  ModuleContract,
  'options' | 'enabled' | 'services' | 'setup' | 'api' | '__requiresConfiguration' | 'blocks' | 'extensions' | 'additions' | 'contributions'
> & {
  readonly blocks?: readonly BlockInput[]
  readonly extensions?: readonly (ModuleAddition | ModelAddition | { readonly model: string; readonly fields: FieldMap })[]
}
type Contribution<T> = T extends ModelAddition ? T : T extends { readonly fields: infer F extends FieldMap }
  ? Omit<T, 'fields'> & { readonly fields: NamedFields<F> }
  : never
type Contributions<T> = T extends readonly (infer Entry)[] ? readonly Contribution<Entry>[] : never
type Descriptor<D> = {
  [K in keyof D as K extends keyof Base ? K : never]: K extends 'blocks' | 'extensions'
    ? Contributions<D[K]>
    : D[K]
}
type Edges = NonNullable<ModuleContract['modules']>
// Index only the supplied edge lists. A missing optional or required key
// must not erase the literal names on the other list.
type PeerNames<M extends Edges> = Extract<M[keyof M & keyof Edges], readonly string[]>[number]
type Context<S extends Schema, P extends object, M extends Edges, Q extends ExtensionPoints> = ModuleServiceContext<
  Readonly<Options<S>>,
  {
    [K in PeerNames<M>]: K extends keyof P ? P[K] : unknown
  }
> & { readonly contributions: PointValues<Q> }
type Tools<C, F> = C & { readonly services: Readonly<F> }
// Keep the declaration structural so an independently published definition
// can be emitted without referencing a package-private unique symbol.
type Registered<D, A> = D & {
  readonly api?: (context: Parameters<NonNullable<ModuleContract['api']>>[0]) => A
}
export type ModuleAPIOf<D> = D extends { readonly enabled: false }
  ? never
  : D extends { readonly api?: (...args: never[]) => infer API }
    ? API
    : object
export type ModuleDeclaration<D, S extends Schema, A> = {
  readonly descriptor: Readonly<D>
  (options: { enabled: false }): Registered<D, A> & { readonly enabled: false }
  (options: Input<S> & { enabled: true }): Registered<D, A>
  (options: Input<S> & { enabled: boolean }): Registered<D, A> & { readonly enabled: boolean }
  (options: Input<S> & { enabled?: boolean }): Registered<D, A>
} & (D extends { readonly extensionPoints: infer Q extends ExtensionPoints }
  ? { extend(values: Additions<Q>): ModuleAddition } : {}) & ({} extends Input<S>
  ? Registered<D, A> & (() => Registered<D, A>)
  : { readonly __requiresConfiguration: true })

type Author<P extends object> = <
  const N extends string,
  const D extends Base,
  const M extends Edges = {},
  const Q extends ExtensionPoints = {},
  S extends Schema = undefined,
  F extends object = {},
  A extends object = object,
>(
  definition: D &
    Record<Exclude<keyof D, keyof Base | 'options' | 'services' | 'api' | 'setup'>, never> & {
      name: N
      extensionPoints?: Q
      modules?: M
      options?: S
      services?: { [K in keyof F]: (context: Context<S, P, M, Q>) => F[K] }
      api?: ((context: Tools<Context<S, P, M, Q>, F>) => A) | (A & { [K in keyof A]: ((...args: never[]) => unknown) | DescriptorOperation })
      setup?: (context: Tools<Context<S, P, M, Q>, F>) => ReturnType<NonNullable<ModuleContract['setup']>>
    },
) => ModuleDeclaration<Descriptor<D> & { readonly name: N }, S, PublicMethods<A>>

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

function declareModule(source: Base & { options?: ZodObject; api?: object }) {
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
  const { options: schema, blocks, extensions, api, extensionPoints, inheritDefaults = false, ...definition } = source
  if (typeof inheritDefaults !== 'boolean') throw new ConfigurationError('inheritDefaults must be boolean.')
  if (extensionPoints !== undefined && (!extensionPoints || Object.getPrototypeOf(extensionPoints) !== Object.prototype ||
      !Object.keys(extensionPoints).length || Object.entries(extensionPoints).some(([key, schema]) =>
        !validModuleName(key) || typeof schema?.safeParse !== 'function')))
    throw new ConfigurationError('Declare named Zod extension points for ' + source.name)
  if (extensions !== undefined && (!Array.isArray(extensions) || extensions.some(item => !item || typeof item !== 'object')))
    throw new ConfigurationError('Expected an array of extensions for ' + source.name)
  const additions = extensions?.filter((item): item is ModuleAddition => 'kind' in item && item.kind === 'module')
  const fieldExtensions = extensions?.filter(item => !('kind' in item && item.kind === 'module'))
  if (api !== undefined && typeof api !== 'function' && (!api || typeof api !== 'object' || !validMethods(api, true)))
    throw new ConfigurationError('Use distinct, non-reserved method names in Module.api.')
  const methods = typeof api === 'object' ? Object.freeze({ ...api }) : undefined
  const operations = [...definition.operations ?? []]
  const occupied = new Set(operations.map(operation => operation.name))
  const seen = new Set<DescriptorOperation>()
  const bindings = new Map<string, string>()
  if (methods) for (const [key, value] of Object.entries(methods as Record<string, DescriptorOperation | ((...args: never[]) => unknown)>)) {
    const name = source.name + '.' + key
    if (occupied.has(name)) throw new ConfigurationError('Duplicate module method ' + name)
    if (typeof value === 'function') continue
    if (seen.has(value)) throw new ConfigurationError('Register each operation under a single API key.')
    seen.add(value)
    if (value.name && value.name !== name)
      throw new ConfigurationError('Operation identity must match ' + name)
    operations.push(value.name ? value : Object.freeze({ ...value, name }))
    bindings.set(key, name)
  }
  const rest = {
    ...definition, inheritDefaults,
    ...(operations.length && { operations }),
    ...(api && { api: methods ? ({ app }: ModuleServiceContext) => {
      const bound = { ...methods } as Record<string, unknown>
      for (const [key, name] of bindings)
        bound[key] = (input: unknown, options?: { idempotencyKey?: string; locale?: string }) => {
          // The host may pass a verified actor to api.execute. Public service
          // methods always take their authority from the current execution.
          const { idempotencyKey, locale } = options ?? {}
          return app.api.execute(name, input, {
            ...(idempotencyKey !== undefined && { idempotencyKey }),
            ...(locale !== undefined && { locale }),
          })
        }
      return Object.freeze(bound)
    } : api }),
    ...(definition.permissions && { permissions: immutable(definition.permissions) }),
    ...(blocks && { blocks: blocks.map(block => ({ ...block, fields: normalizeFields(block.fields, block.id) })) }),
    ...(extensionPoints && { extensionPoints: Object.freeze({ ...extensionPoints }) }),
    ...(additions?.length && { additions }),
    ...(fieldExtensions?.length && { extensions: fieldExtensions.map(extension => 'kind' in extension ? extension : ({
      ...extension, fields: normalizeFields(extension.fields, extension.model),
    })) }),
  }
  if (
    'services' in rest &&
    (!rest.services ||
      typeof rest.services !== 'object' ||
      Object.getPrototypeOf(rest.services) !== Object.prototype)
  )
    throw new ConfigurationError('Module services must be a plain record of factories.')
  if (
    schema !== undefined &&
    (!schema?.shape || typeof schema.safeParse !== 'function' || 'enabled' in schema.shape)
  )
    throw new ConfigurationError(
      `Module "${source.name}" needs a Zod object without the reserved enabled property.`,
    )
  if (methods && rest.api)
    Object.defineProperty(rest.api, publicKeys, { value: Object.freeze(Object.keys(methods)) })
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
    ...('services' in rest && { services: Object.freeze({ ...(rest.services as object) }) }),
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
    ...(extensionPoints && { extend: { value: (values: ModuleAddition['values']) =>
      moduleAddition({ name, ...(descriptor.version && { version: descriptor.version }) }, values) } }),
    descriptor: { value: descriptor },
    [brand]: { value: configure },
  })
  return Object.freeze(configure)
}

export const Module = ((source?: Base) =>
  source === undefined ? declareModule : declareModule(source)) as unknown as Author<object> &
  (<Peers extends object>() => Author<Peers>)

export function normalizeModule(module: ModuleContract): ModuleContract {
  if (typeof module !== 'function') return module
  if (!Object.hasOwn(module, brand) || Reflect.get(module, brand) !== module)
    throw new ConfigurationError('Register a module created by Module().')
  return (module as () => ModuleContract)()
}
