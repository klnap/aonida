import { resolveModules } from '../models/registry.js'
import type { Module } from '../models/types.js'
import { nativeModules } from './native-modules.js'

/** Only package specifiers and declared edges cross into the browser entry. */
export function moduleDashboard(modules: readonly Module[] = []) {
  const enabled = resolveModules([...nativeModules, ...modules])
  const entries = enabled.filter(item => item.dashboardEntry)
  const imports = entries.map((item, index) =>
    `import contribution${index} from ${JSON.stringify(item.dashboardEntry)}`).join('\n')
  const checks = entries.map((item, index) =>
    `if (contribution${index}?.id !== ${JSON.stringify(item.name)}) throw new Error("Dashboard entry owner mismatch: ${item.name}")`).join('\n')
  const extensions = entries.map((item, index) =>
    `{ ...contribution${index}, dependencies: ${JSON.stringify(edges(item))} }`)
  return { imports, checks, extensions, dependencies: Object.fromEntries(enabled.map(item => [item.name, edges(item)])) }
}

function edges(item: Module) {
  return [...(item.modules?.required ?? []), ...(item.modules?.optional ?? [])]
}
