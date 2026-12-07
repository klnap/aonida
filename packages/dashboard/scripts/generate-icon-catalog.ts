import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const sourceDirectory = fileURLToPath(new URL('../src/', import.meta.url))
const target = new URL('../src/assets/icon-catalog.generated.ts', import.meta.url)
const names = new Set<string>()

for await (const path of new Bun.Glob('**/*.{tsx,ts}').scan({ cwd: sourceDirectory, absolute: true })) {
  if (path.endsWith('.generated.ts')) continue
  const source = await Bun.file(path).text()
  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]@tabler\/icons-react['"]/g)) {
    for (const specifier of match[1]!.split(',')) {
      const name = specifier.trim().split(/\s/)[0]!
      if (/^Icon[A-Z]\w+$/.test(name)) names.add(name)
    }
  }
}

const exports = [...names].sort().join(', ')
await writeFile(target, [
  '// Generated from Tabler icon imports in the Dashboard. Do not edit by hand.',
  `import { ${exports} } from '@tabler/icons-react'`,
  `export const iconCatalog = { ${exports} } as const`,
  '',
].join('\n'))

console.log(`Generated lazy Dashboard icon catalog from ${names.size} Tabler icons.`)
