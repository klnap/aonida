import type { DashboardField } from '@aonida/runtime/dashboard-contract'

export function collectionFieldRenames(fields: readonly DashboardField[]): ReadonlyMap<string, string> {
  return new Map(fields.flatMap(field => field.previousName ? [[field.previousName, field.name] as const] : []))
}

export function renameFieldKeys<T>(values: Readonly<Record<string, T>>, renames: ReadonlyMap<string, string>) {
  if (![...renames.keys()].some(name => Object.hasOwn(values, name))) return values
  return Object.fromEntries(Object.entries(values).flatMap(([previous, value]) => {
    const name = renames.get(previous)
    if (name && Object.hasOwn(values, name)) return []
    return [[name ?? previous, value] as const]
  }))
}

export function renameCollectionSort(sort: string | undefined, renames: ReadonlyMap<string, string>) {
  if (!sort) return sort
  const prefix = sort.startsWith('-') ? '-' : ''
  const name = renames.get(sort.slice(prefix.length))
  return name ? prefix + name : sort
}
