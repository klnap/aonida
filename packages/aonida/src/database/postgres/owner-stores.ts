import type { CompiledSchema } from '../../models/schema.js'
import type { Module } from '../../models/types.js'
import type { DatabaseAdapter, DatabaseTransaction } from '../types.js'
import type { Database } from './types.js'
import { fail } from '../../errors.js'

interface OwnerExecution {
  readonly owner: string
  readonly operation: string
  readonly database: DatabaseTransaction
  readonly models: CompiledSchema['models']
  readonly options?: Module['options']
  readonly live: () => boolean
}

// Only package composition can give a native handler this lookup. AppContext stays capability-free.
const executions = new WeakMap<object, OwnerExecution>()

export function bindOwnerExecution(context: object, execution: OwnerExecution) {
  executions.set(context, execution)
}

export function ownerExecution(context: object, owner: string, operation: string) {
  const execution = executions.get(context)
  if (execution?.owner !== owner || execution.operation !== operation || !execution.live())
    fail('RECORD_ACCESS_DENIED', 'This operation requires its registered module execution.')
  return execution
}

type Binding = (context: DatabaseAdapter | DatabaseTransaction, database: Database) => void
const packages = new Map<string, { name: string; url: URL; persistedName: string; bind: Binding }>()
const applications = new WeakMap<CompiledSchema, readonly Binding[]>()

/** Package composition only. Never accept executable bindings from app declarations. */
export function nativeModule<const M extends Module & { migrations: URL }>(descriptor: M, bind: Binding, persistedName = descriptor.name): M {
  packages.set(descriptor.migrations.href, { name: descriptor.name, url: descriptor.migrations, persistedName, bind })
  return descriptor
}

function registrationFor(module: Module) {
  if (!(module.migrations instanceof URL)) return
  for (const [directory, registration] of packages) {
    if (registration.url !== module.migrations && directory !== module.migrations.href) continue
    if (registration.name !== module.name || registration.url !== module.migrations || directory !== module.migrations.href)
      fail('INVALID_CONFIG', `Use the original "${registration.name}" module descriptor instead of copying its migration directory.`)
    return registration
  }
}

export function migrationModuleName(module: Module): string {
  return registrationFor(module)?.persistedName ?? module.name
}

export function registerOwnerStores(schema: CompiledSchema, modules: readonly Module[]): void {
  const active: Binding[] = []
  for (const module of modules) {
    if (module.enabled === false) continue
    const registration = registrationFor(module)
    if (registration) active.push(registration.bind)
  }
  if (active.length) applications.set(schema, active)
}

export function bindOwnerStores(schema: CompiledSchema, context: DatabaseAdapter | DatabaseTransaction, db: Database): void {
  for (const bind of applications.get(schema) ?? []) bind(context, db)
}
