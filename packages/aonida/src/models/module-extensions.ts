import type { input, output, ZodType } from 'zod'
import { ConfigurationError } from '../errors.js'
import type { Module } from './types.js'
import { snapshot } from './snapshot.js'

export type ExtensionPoints = Readonly<Record<string, ZodType<{ name: string }>>>
export type Additions<P extends ExtensionPoints> = {
  readonly [K in keyof P]?: readonly input<P[K]>[]
}
export type Contributions<P extends ExtensionPoints> = {
  readonly [K in keyof P]: readonly output<P[K]>[]
}

export interface ModuleAddition {
  readonly kind: 'module'
  readonly module: string
  readonly version?: string
  readonly values: Readonly<Record<string, readonly unknown[]>>
}

export function moduleAddition(owner: Module, values: ModuleAddition['values']): ModuleAddition {
  if (!values || Object.getPrototypeOf(values) !== Object.prototype || !Object.keys(values).length)
    throw new ConfigurationError('Supply named contributions for ' + owner.name)
  return snapshot({
    kind: 'module',
    module: owner.name,
    ...(owner.version && { version: owner.version }),
    values,
  })
}

/** Only the receiving module interprets data. A contribution grants no access to its services. */
export function resolveContributions(modules: readonly Module[], local: readonly ModuleAddition[]) {
  const owners = new Map(modules.map((module) => [module.name, module]))
  const entries = new Map<string, Map<string, { source: string; value: { name: string } }>>()
  function collect(addition: ModuleAddition, source: string) {
    if (
      !addition?.values ||
      addition.kind !== 'module' ||
      Object.getPrototypeOf(addition.values) !== Object.prototype ||
      !Object.keys(addition.values).length
    )
      throw new ConfigurationError('Invalid module contribution from ' + source)
    const owner = owners.get(addition.module)
    if (!owner || addition.version !== owner.version)
      throw new ConfigurationError(
        'Missing or incompatible target ' + addition.module + ' for ' + source,
      )
    for (const [key, items] of Object.entries(addition.values)) {
      const path = owner.name + '.' + key
      const schema = owner.extensionPoints?.[key]
      if (
        !schema ||
        !owner.extensionPoints ||
        !Object.hasOwn(owner.extensionPoints, key) ||
        !Array.isArray(items) ||
        !items.length
      )
        throw new ConfigurationError('Unknown or empty contribution ' + path + ' from ' + source)
      const list = entries.get(path) ?? new Map()
      for (const item of items) {
        let parsed
        try {
          parsed = schema.safeParse(item)
        } catch {
          throw new ConfigurationError(
            'Expected synchronous validation for ' + path + ' from ' + source,
          )
        }
        if (!parsed.success || typeof parsed.data?.name !== 'string' || !parsed.data.name.trim())
          throw new ConfigurationError('Invalid named contribution ' + path + ' from ' + source)
        const value = parsed.data
        const previous = list.get(value.name)
        if (previous)
          throw new ConfigurationError(
            'Duplicate contribution to ' + path + ' from ' + previous.source + ' and ' + source,
          )
        list.set(value.name, { source, value })
      }
      entries.set(path, list)
    }
  }
  for (const module of modules)
    for (const addition of module.additions ?? []) collect(addition, module.name)
  for (const [index, item] of local.entries()) collect(item, 'Config.extensions[' + index + ']')
  return modules.map((owner) => {
    if (!owner.extensionPoints) return owner
    const contributions = Object.fromEntries(
      Object.keys(owner.extensionPoints).map((key) => {
        const list = entries.get(owner.name + '.' + key)
        return [key, Array.from(list?.values() ?? [], (entry) => entry.value)]
      }),
    )
    return { ...owner, contributions: snapshot(contributions) }
  })
}
