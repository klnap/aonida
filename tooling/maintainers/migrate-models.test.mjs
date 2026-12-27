import { expect, test } from 'vite-plus/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const migrate = fileURLToPath(new URL('../../scripts/migrate-models.mjs', import.meta.url))
const source = `import { Model as M } from 'aonida'
import { text as title, array, reference, blocks } from 'aonida/fields'
export default M.singleton({ name: 'settings', fields: {
  title: title({ required: true }),
  link: reference('settings',),
  items: array({ fields: { label: title() } }),
  body: blocks({ blocks: [{ id: 'hero', fields: { body: title() } }] }),
} })`

test('migrations preserve nested optionality and validate every input before writing', () => {
  const folder = mkdtempSync(join(tmpdir(), 'model-migration-'))
  const path = join(folder, 'settings.ts')
  const dynamic = join(folder, 'dynamic.ts')
  const run = (...files) => execFileSync('bun', [migrate, ...files], { stdio: 'pipe' })
  try {
    writeFileSync(path, source)
    for (const invalid of ['title({ ...rules })', 'unknown()', 'title(']) {
      writeFileSync(dynamic, source.replace('label: title()', 'label: ' + invalid))
      expect(() => run(path, dynamic)).toThrow()
      expect(readFileSync(path, 'utf8')).toBe(source)
    }
    run(path)
    const result = readFileSync(path, 'utf8')
    expect(ts.createSourceFile(path, result, ts.ScriptTarget.Latest).parseDiagnostics).toHaveLength(
      0,
    )
    expect(result).toContain('M({ singleton: true,')
    expect(result).toContain('schema: {')
    expect(result).toContain('title({ required: true })')
    expect(result.match(/required: false/g)).toHaveLength(5)
    run(path)
    expect(readFileSync(path, 'utf8')).toBe(result)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}, 30000)
