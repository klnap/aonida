import type { Module } from 'aonida/models/types'

// Register at package composition time. An application using the same name must not inherit issued grants.
const namespaces = new WeakMap<URL, { name: string; directory: string; resource: string }>()

export function retainPermissionNamespace(module: Module & { migrations: URL }, resource: string) {
  namespaces.set(module.migrations, { name: module.name, directory: module.migrations.href, resource })
}

export function permissionNamespace(module: Module): string {
  if (!(module.migrations instanceof URL)) return module.name
  const entry = namespaces.get(module.migrations)
  return entry && entry.name === module.name && entry.directory === module.migrations.href ? entry.resource : module.name
}
