import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import * as icons from '@medusajs/icons'

const names = Object.keys(icons).filter(name => name !== 'default' && isIcon(icons[name as keyof typeof icons])).sort()
const target = fileURLToPath(new URL('../src/assets/icon-catalog.generated.ts', import.meta.url))
const lines = [
  '// Generated from the installed @medusajs/icons package. Do not edit by hand.',
  `import { ${names.join(', ')} } from '@medusajs/icons'`,
  `export const iconCatalog = { ${names.map(name => `${name}`).join(', ')} } as const`,
  '',
]
await writeFile(target, lines.join('\n'))
console.log(`Generated lazy Dashboard icon catalog from ${names.length} named exports.`)

function isIcon(value: unknown): boolean {
  return typeof value === 'function' || typeof value === 'object' && value !== null && '$$typeof' in value
}
