import type { CompiledSchema } from '../../models/schema.js'
import type { Module } from '../../models/types.js'
import type { DatabaseAdapter, DatabaseTransaction } from '../types.js'
import type { Database } from './types.js'

type Binding = (context: DatabaseAdapter | DatabaseTransaction, database: Database) => void
const packages = new WeakMap<URL, { name: string; directory: string; bind: Binding }>()
const applications = new WeakMap<CompiledSchema, readonly Binding[]>()

/** Package composition only. Never accept executable bindings from app declarations. */
export function nativeModule<const M extends Module & { migrations: URL }>(descriptor: M, bind: Binding): M {
  packages.set(descriptor.migrations, { name: descriptor.name, directory: descriptor.migrations.href, bind })
  return descriptor
}

export function registerOwnerStores(schema: CompiledSchema, modules: readonly Module[]): void {
  const active: Binding[] = []
  for (const module of modules) {
    if (module.enabled === false || !(module.migrations instanceof URL)) continue
    const registration = packages.get(module.migrations)
    if (registration && registration.name === module.name && registration.directory === module.migrations.href)
      active.push(registration.bind)
  }
  if (active.length) applications.set(schema, active)
}

export function bindOwnerStores(schema: CompiledSchema, context: DatabaseAdapter | DatabaseTransaction, db: Database): void {
  for (const bind of applications.get(schema) ?? []) bind(context, db)
}
