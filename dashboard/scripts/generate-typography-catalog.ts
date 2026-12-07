import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const presetTypographyPath = resolve(root, '../apps/playground/node_modules/@medusajs/ui-preset/src/theme/tokens/typography.ts')
const source = await readFile(presetTypographyPath, 'utf8')
const names = [...source.matchAll(/^\s*"\.([a-z0-9-]+)":\s*\{/gm)].map(match => match[1]).filter((name): name is string => !!name)
if (!names.length) throw new Error(`Could not read typography token names from ${presetTypographyPath}`)

const output = `/** Generated from the installed @medusajs/ui-preset typography token source. Do not edit by hand. */\nexport const typographyScale = ${JSON.stringify(names, null, 2)} as const\n`
await writeFile(resolve(root, 'src/modules/ui-playground/typography-catalog.generated.ts'), output)
console.log(`Generated ${names.length} typography utilities from @medusajs/ui-preset.`)
