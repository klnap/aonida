import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { generateDeclaration } from './declaration-generator.js'
import { generateOperation } from './operation-generator.js'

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
    const registered = await readFile(config, 'utf8')
    for (const invalid of [registered.replace('[Article]', '[]'), registered.replace('[Article]', '[Article, Article]'),
      registered.replace('import Article', '// import Article')]) {
      await writeFile(config, invalid)
      expect(await generateDeclaration(root, 'model', 'article')).toMatchObject({ status: 'conflict' })
      expect(await readFile(config, 'utf8')).toBe(invalid)
    }
    const formatted = registered.replace("import Article from './models/article.js'\n", 'import Article from "./models/article.js";\r\n')
    await writeFile(config, formatted)
    const move = await generateDeclaration(root, 'module', 'editorial', 'article')
    if (!('revision' in move)) throw Error('Expected move revision')
    await generateDeclaration(root, 'module', 'editorial', 'article', move.revision)
    const result = await readFile(config, 'utf8')
    expect(result).toBe(move.edits.reduce((text, edit) =>
      text.slice(0, edit.start) + edit.text + text.slice(edit.end), formatted))
    expect(result).not.toContain('import Article')
    expect(result).toContain('models: []')
    expect(result).toContain('modules: [Editorial]')
    expect(await generateDeclaration(root, 'model', 'article')).toMatchObject({ status: 'conflict' })
    expect(await readFile(join(root, 'modules/editorial/index.ts'), 'utf8')).toContain('models: [Article]')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('previews a module in its owner and applies its public registration once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  const config = join(root, 'app.config.ts')
  const source = "import { Config } from 'aonida'\nexport default Config({ modules: [] })"
  try {
    await writeFile(config, source)
    const preview = await generateDeclaration(root, 'module', 'inventory')
    expect(preview).toMatchObject({
      status: 'new',
      file: 'modules/inventory/index.ts',
      config: 'app.config.ts',
      binding: 'Inventory',
      owner: 'inventory',
      placement: { owner: 'inventory', test: 'modules/inventory/index.test.ts' },
      imported: "import Inventory from './modules/inventory/index.js'",
      registration: 'modules: [Inventory]',
      content: "import { Module } from 'aonida'\n\nexport default Module({ name: 'inventory', inheritDefaults: true, models: [] })\n",
      files: [{ path: 'modules/inventory/index.ts', status: 'new' }, { path: 'app.config.ts', status: 'update' }],
    })
    expect(preview.content).not.toContain('packages/aonida/src')
    expect(await readdir(root)).toEqual(['app.config.ts'])
    if (!('revision' in preview)) throw Error('Expected module preview')

    await generateDeclaration(root, 'module', 'inventory', undefined, preview.revision)
    const registered = await readFile(config, 'utf8')
    expect(registered.match(/import Inventory from '\.\/modules\/inventory\/index\.js'/g)).toHaveLength(1)
    expect(registered.match(/modules:\s*\[Inventory\]/g)).toHaveLength(1)
    expect(await readFile(join(root, 'modules/inventory/index.ts'), 'utf8')).toBe(preview.content)
    expect(await generateDeclaration(root, 'module', 'inventory')).toMatchObject({ status: 'unchanged' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('model and module declarations use package public imports across repeated generation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  const config = join(root, 'app.config.ts')
  try {
    await writeFile(config, "import { Config } from 'aonida'\nexport default Config({ models: [], modules: [] })\n")
    for (const [kind, name, file, sourceImport, appImport, registration] of [
      ['model', 'article', 'models/article.ts', "from 'aonida/fields'", "'./models/article.js'", 'models: [Article]'],
      ['module', 'editorial', 'modules/editorial/index.ts', "from 'aonida'", "'./modules/editorial/index.js'", 'modules: [Editorial]'],
    ] as const) {
      const preview = await generateDeclaration(root, kind, name)
      if (!('revision' in preview)) throw Error('Expected generator preview')
      expect(preview).toMatchObject({ file, imported: expect.stringContaining(appImport), registration })
      expect(preview.content).toContain(sourceImport)
      expect(preview.content).not.toContain('packages/aonida/src')
      await generateDeclaration(root, kind, name, undefined, preview.revision)
      expect(await generateDeclaration(root, kind, name)).toMatchObject({ status: 'unchanged', file })
    }
    const registered = await readFile(config, 'utf8')
    expect(registered.match(/import Article from '\.\/models\/article\.js'/g)).toHaveLength(1)
    expect(registered.match(/import Editorial from '\.\/modules\/editorial\/index\.js'/g)).toHaveLength(1)
    expect(registered.match(/models:\s*\[Article\]/g)).toHaveLength(1)
    expect(registered.match(/modules:\s*\[Editorial\]/g)).toHaveLength(1)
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

test('a move requires one registration and the same model source reviewed in preview', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  const config = join(root, 'app.config.ts')
  const source = "import Article from './models/article.js'\nexport default Config({ models: [Article] })"
  const move = (revision?: string) => generateDeclaration(root, 'module', 'editorial', 'article', revision)
  try {
    await writeFile(config, 'export default Config({ models: [] })')
    const article = await generateDeclaration(root, 'model', 'article')
    if (!('revision' in article)) throw Error('Expected model preview')
    await generateDeclaration(root, 'model', 'article', undefined, article.revision)
    const misleading = "/*\nimport Article from './models/article.js'\n*/\n" +
      source.replace('models/article.js', 'models/other.js')
    await writeFile(config, misleading)
    expect(await move()).toMatchObject({ status: 'manual' })
    expect(await readFile(config, 'utf8')).toBe(misleading)
    await writeFile(config, source.replace('[Article]', '[Article, Article]'))
    expect(await move()).toMatchObject({ status: 'manual' })
    await writeFile(config, source)
    const preview = await move()
    if (!('revision' in preview)) throw Error('Expected move preview')
    const model = join(root, 'models/article.ts')
    await writeFile(model, article.content + '// author edit\n')
    await expect(move(preview.revision)).rejects.toThrow('Stale preview')
    await rm(model)
    await expect(move()).rejects.toThrow('Missing model')
    expect(await readFile(config, 'utf8')).toBe(source)
    expect(await readdir(root)).not.toContain('modules')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('resumes an interrupted registration only after a new preview of the identical declaration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  const config = join(root, 'app.config.ts')
  const original = 'export default Config({ models: [] })'
  const generate = (revision?: string) => generateDeclaration(root, 'model', 'article', undefined, revision)
  try {
    await writeFile(config, original)
    const preview = await generate()
    if (!('revision' in preview)) throw Error('Expected model preview')
    await generate(preview.revision)
    await writeFile(config, original)
    await expect(generate(preview.revision)).rejects.toThrow('Stale preview')
    const recovery = await generate()
    expect(recovery).toMatchObject({ status: 'resume', files: [
      { path: 'models/article.ts', status: 'unchanged' }, { path: 'app.config.ts', status: 'update' },
    ] })
    if (!('revision' in recovery)) throw Error('Expected recovery preview')
    await generate(recovery.revision)
    expect(await generate()).toMatchObject({ status: 'unchanged', files: [{ status: 'unchanged' }, { status: 'unchanged' }] })
    await writeFile(join(root, 'models/article.ts'), '// custom model')
    expect(await generate()).toMatchObject({ status: 'conflict', files: [{ status: 'conflict' }, { status: 'unchanged' }] })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('detects an existing ID under another file and binding without executing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'declarations-'))
  try {
    await writeFile(join(root, 'app.config.ts'), "import News from './news.js'\nexport default Config({ models: [News] })")
    await writeFile(join(root, 'news.ts'), "throw Error('offline only')\nexport default Model({ name: 'article' })")
    expect(await generateDeclaration(root, 'model', 'article')).toMatchObject({ status: 'conflict' })
    expect(await generateDeclaration(root, 'model', 'author')).toMatchObject({ status: 'new' })
    expect(await readdir(root)).toEqual(['app.config.ts', 'news.ts'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('previews and applies a permission-scoped operation, its test and one module registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operations-'))
  const module = join(root, 'modules/orders')
  try {
    await mkdir(module, { recursive: true })
    const index = join(module, 'index.ts')
    const original =
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders', models: [] })\n"
    await writeFile(index, original)
    const preview = await generateOperation(root, 'orders', 'approveOrder', 'orders:approve')
    expect(await readdir(module)).toEqual(['index.ts'])
    expect(preview).toMatchObject({
      status: 'new',
      name: 'orders.approveOrder',
      permission: 'orders:approve',
    })
    if (!('revision' in preview)) throw Error('Expected operation preview')
    expect(preview.files.map((file) => file.path)).toEqual([
      'modules/orders/operations/approveOrder.ts',
      'modules/orders/operations/approveOrder.test.ts',
      'modules/orders/index.ts',
    ])
    const operation = preview.files[0]!.content
    expect(operation).toContain('Operation.mutation({')
    expect(operation).toContain("access: { permission: 'orders:approve' }")
    expect(operation).toContain('input: z.object({ id: z.string().min(1) })')
    expect(operation).not.toContain('orderId')
    expect(operation).toContain('run: ({ input }) => ({ accepted: true, id: input.id })')
    await generateOperation(root, 'orders', 'approveOrder', 'orders:approve', preview.revision)
    const registered = await readFile(index, 'utf8')
    expect(registered).toContain("import ApproveOrder from './operations/approveOrder.js'")
    expect(registered).toContain('operations: [ApproveOrder]')
    expect(registered).toContain("permissions: { approve: 'Run operation' }")
    expect(await generateOperation(root, 'orders', 'approveOrder', 'orders:approve')).toMatchObject(
      { status: 'unchanged' },
    )
    const testSource = await readFile(join(module, 'operations/approveOrder.test.ts'), 'utf8')
    expect(testSource).toContain("assert.equal(operation.access.permission, 'orders:approve')")
    expect(testSource).toContain("operation.input.parse({ id: '' })")
    expect(testSource).toContain('assert.equal(authorizeAccess(unauthorized, operation.access, {}).allowed, false)')
    expect(testSource).toContain('assert.equal(authorizeAccess(authorized, operation.access, {}).allowed, true)')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('operation generation refuses stale previews, unsupported registration and unsafe permissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operations-'))
  const module = join(root, 'modules/orders')
  try {
    await mkdir(module, { recursive: true })
    const index = join(module, 'index.ts')
    await writeFile(
      index,
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n",
    )
    await expect(generateOperation(root, 'orders', 'approveOrder', 'system:admin')).rejects.toThrow(
      'Invalid',
    )
    const preview = await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder')
    if (!('revision' in preview)) throw Error('Expected operation preview')
    await writeFile(
      index,
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders', operations: dynamic })\n",
    )
    expect(
      await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder'),
    ).toMatchObject({ status: 'manual' })
    await writeFile(
      index,
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders', models: [] })\n",
    )
    await expect(
      generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder', preview.revision),
    ).rejects.toThrow('Stale')
    expect(await readdir(module)).toEqual(['index.ts'])
    await writeFile(
      index,
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders', operations: [] })\n",
    )
    const safe = await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder')
    if (!('revision' in safe)) throw Error('Expected operation preview')
    const operationPath = join(module, 'operations/approveOrder.ts')
    await mkdir(join(module, 'operations'))
    await writeFile(operationPath, 'export default false\n')
    expect(
      await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder'),
    ).toMatchObject({ status: 'conflict' })
    expect(await readFile(index, 'utf8')).toContain('operations: []')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('operation paths reject symlinked directories and escaped owners before writing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operations-'))
  const outside = await mkdtemp(join(tmpdir(), 'operation-outside-'))
  const module = join(root, 'modules/orders')
  try {
    await mkdir(module, { recursive: true })
    await writeFile(
      join(module, 'index.ts'),
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders', operations: [] })\n",
    )
    await symlink(outside, join(module, 'operations'))
    await expect(
      generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder'),
    ).rejects.toThrow('Unsafe')
    await expect(
      generateOperation(root, '../outside', 'approveOrder', 'orders:approveOrder'),
    ).rejects.toThrow('Invalid')
    expect(await readdir(outside)).toEqual([])
    expect((await readdir(module)).sort()).toEqual(['index.ts', 'operations'])
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('operation registration preserves trailing commas and rejects duplicate bindings and permissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operations-'))
  const module = join(root, 'modules/orders')
  const index = join(module, 'index.ts')
  try {
    await mkdir(module, { recursive: true })
    const trailingComma = "import { Module } from 'aonida'\nexport default Module({ name: 'orders', })\n"
    await writeFile(index, trailingComma)
    const preview = await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder')
    if (!('revision' in preview)) throw Error('Expected operation preview')
    await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder', preview.revision)
    const registered = await readFile(index, 'utf8')
    expect(registered).toContain("Module({ operations: [ApproveOrder], permissions: { approveOrder: 'Run operation' }, name: 'orders', })")

    await rm(join(module, 'operations'), { recursive: true, force: true })
    const conflicts = [
      "import { Module } from 'aonida'\nconst ApproveOrder = 1\nexport default Module({ name: 'orders' })\n",
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders', permissions: { approveOrder: 'one', approveOrder: 'two' } })\n",
      "import { Module } from 'aonida'\nexport default Module({ name: 'other', name: 'orders' })\n",
      "import { Module as AppModule } from 'aonida'\nexport default Module({ name: 'orders' })\n",
    ]
    for (const source of conflicts) {
      await writeFile(index, source)
      expect(await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder')).toMatchObject({ status: 'manual' })
      expect(await readFile(index, 'utf8')).toBe(source)
      expect(await readdir(module)).toEqual(['index.ts'])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
