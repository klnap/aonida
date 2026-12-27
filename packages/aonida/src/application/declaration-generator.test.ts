import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { generateDeclaration } from './declaration-generator.js'

test('previews without writes and moves an explicitly registered model only once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  const config = join(root, 'app.config.ts')
  try {
    await writeFile(config, "import { Config } from 'aonida'\nexport default Config({ models: [] })")
    const preview = await generateDeclaration(root, 'model', 'article')
    expect(await readdir(root)).toEqual(['app.config.ts'])
    expect(preview).toHaveProperty('revision')
    if (!('revision' in preview)) throw Error('Expected revision')
    await generateDeclaration(root, 'model', 'article', undefined, preview.revision)
    expect(await generateDeclaration(root, 'model', 'article')).toMatchObject({ status: 'unchanged' })
    const move = await generateDeclaration(root, 'module', 'editorial', 'article')
    if (!('revision' in move)) throw Error('Expected move revision')
    await generateDeclaration(root, 'module', 'editorial', 'article', move.revision)
    const result = await readFile(config, 'utf8')
    expect(result).toContain('models: []')
    expect(result).toContain('modules: [Editorial]')
    expect(await readFile(join(root, 'modules/editorial/index.ts'), 'utf8')).toContain('models: [Article]')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('preserves computed, stale and symlinked targets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  const config = join(root, 'app.config.ts')
  try {
    await writeFile(config, 'export default Config({ models: [] })')
    const preview = await generateDeclaration(root, 'model', 'article')
    if (!('revision' in preview)) throw Error('Expected revision')
    await writeFile(config, 'export default Config({ models: [], modules: [] })')
    await expect(generateDeclaration(root, 'model', 'article', undefined, preview.revision)).rejects.toThrow('Stale')
    await writeFile(config, 'export default Config({ models: computed })')
    expect(await generateDeclaration(root, 'model', 'article')).toMatchObject({ status: 'manual' })
    await symlink(tmpdir(), join(root, 'models'))
    await expect(generateDeclaration(root, 'model', 'article')).rejects.toThrow('Unsafe')
    await expect(generateDeclaration(root, 'model', '../escape')).rejects.toThrow('Invalid')
  } finally { await rm(root, { recursive: true, force: true }) }
})
