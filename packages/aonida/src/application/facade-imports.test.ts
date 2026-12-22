import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('Bun discovers local runtime bindings without evaluating the configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-facade-imports-'))
  try {
    await writeFile(join(root, 'app.config.ts'), "import './feature.js'; throw Error('evaluated')")
    await writeFile(join(root, 'feature.ts'), [
      "import { loans as lending, type inventory } from '#aonida/facades'",
      "import { browser } from '#aonida/dashboard/facades'",
      "export const captured = lending.approve",
      "export const unrelated = browser",
    ].join('\n'))
    const program = [
      "import { facadeImports } from './packages/aonida/src/application/facade-imports.ts'",
      "const root = process.env.FACADE_FIXTURE",
      "console.log(JSON.stringify(await facadeImports(root, root + '/app.config.ts')))",
    ].join('\n')
    const output = execFileSync('bun', ['-e', program], {
      cwd: new URL('../../../../', import.meta.url),
      env: { ...process.env, FACADE_FIXTURE: root }, encoding: 'utf8',
    })
    expect(JSON.parse(output)).toEqual(['loans'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
