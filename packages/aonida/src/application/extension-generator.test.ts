import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vite-plus/test'
import { generateDashboardMember, generateModuleMember, generateModuleTest, generateProvider } from './extension-generator.js'
import { generateOperation } from './operation-generator.js'

// Generated entries load the built package on their first import.
test('previews and applies jobs, workflows and field types with explicit module registration', { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(import.meta.dirname, '.aonida-module-members-'))
  const module = join(root, 'modules/orders')
  const index = join(module, 'index.ts')
  try {
    await mkdir(module, { recursive: true })
    await writeFile(index, "import { Module } from 'aonida'\nexport default Module({ name: 'orders', })\n")
    for (const [kind, name, collection, importName, permission] of [
      ['job', 'refreshIndex', 'jobs', 'Job', undefined],
      ['workflow', 'fulfillOrder', 'workflows', 'Workflow', 'orders:fulfillOrder'],
      ['field', 'barcodeLabel', 'fields', 'FieldType', undefined],
      ['email', 'orderConfirmation', 'notifications', 'Notification', undefined],
    ] as const) {
      const preview = await generateModuleMember(root, kind, 'orders', name, permission)
      expect(preview).toMatchObject({ status: 'new', name: `orders.${name}` })
      if (!('revision' in preview)) throw Error('Expected module member preview')
      expect(await readdir(join(module, kind === 'field' ? 'fields' : `${kind}s`)).catch(() => [])).toEqual([])
      expect(preview.files[0]?.content).toContain(`import { ${importName} } from '${kind === 'email' ? 'aonida/notifications' : 'aonida'}'`)
      if (kind === 'email') {
        expect(preview.files[0]?.content).toContain("name: 'orders.orderconfirmation'")
        expect(preview.files[0]?.content).toContain("messageKey: 'orders.orderconfirmation'")
      }
      expect(preview.files[0]?.content).not.toContain('packages/aonida/src')
      await generateModuleMember(root, kind, 'orders', name, permission, preview.revision)
      const directory = kind === 'field' ? 'fields' : kind === 'email' ? 'notifications' : `${kind}s`
      const generated = await import(pathToFileURL(join(module, directory, `${name}.ts`)).href)
      expect(generated.default).toBeDefined()
      expect(generated.default.name ?? generated.default.type).toBe(kind === 'field' ? name : `orders.${kind === 'email' ? name.toLowerCase() : name}`)
      const registered = await readFile(index, 'utf8')
      expect(registered).toContain(`${collection}: [${name[0]!.toUpperCase()}${name.slice(1)}]`)
      if (permission) expect(registered).toContain(`${name}: 'Run workflow'`)
      expect(await generateModuleMember(root, kind, 'orders', name, permission)).toMatchObject({ status: 'unchanged' })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual registration and conflicting generated files never mutate a module', async () => {
  const root = await mkdtemp(join(tmpdir(), 'module-members-'))
  const module = join(root, 'modules/orders')
  const index = join(module, 'index.ts')
  try {
    await mkdir(join(module, 'jobs'), { recursive: true })
    const source = "import { Module } from 'aonida'\nexport default Module({ name: 'orders', jobs: dynamic })\n"
    await writeFile(index, source)
    expect(await generateModuleMember(root, 'job', 'orders', 'refreshIndex')).toMatchObject({ status: 'manual' })
    expect(await readFile(index, 'utf8')).toBe(source)
    const target = join(module, 'jobs/refreshIndex.ts')
    await writeFile(target, '// owner file')
    await writeFile(index, "import { Module } from 'aonida'\nexport default Module({ name: 'orders', jobs: [] })\n")
    expect(await generateModuleMember(root, 'job', 'orders', 'refreshIndex')).toMatchObject({ status: 'conflict' })
    expect(await readFile(target, 'utf8')).toBe('// owner file')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('previews and creates a standalone module test without changing its declaration', async () => {
  const root = await mkdtemp(join(process.cwd(), '.aonida-module-test-'))
  const module = join(root, 'modules/orders')
  const index = join(module, 'index.ts')
  try {
    await mkdir(module, { recursive: true })
    const source = "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n"
    await writeFile(index, source)
    const preview = await generateModuleTest(root, 'orders')
    expect(preview).toMatchObject({ status: 'new', owner: 'orders' })
    expect(await readdir(module)).toEqual(['index.ts'])
    expect(preview.files[0]?.content).toContain("import module from './index.js'")
    expect(preview.files[0]?.content).toContain("assert.equal(module.name, 'orders')")
    const applied = await generateModuleTest(root, 'orders', preview.revision)
    expect(applied).toMatchObject({ status: 'created' })
    expect(await readFile(index, 'utf8')).toBe(source)
    expect(await generateModuleTest(root, 'orders')).toMatchObject({ status: 'unchanged' })
    const execution = spawnSync('bun', ['test', join(module, 'index.test.ts')], { cwd: root, encoding: 'utf8' })
    expect(execution.status, execution.stderr + execution.stdout).toBe(0)
    expect(execution.stdout + execution.stderr).toMatch(/1 pass/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('generated operation and test run without a Vite Plus consumer dependency', async () => {
  const root = await mkdtemp(join(process.cwd(), '.aonida-operation-consumer-'))
  const module = join(root, 'modules/orders')
  try {
    await mkdir(module, { recursive: true })
    await writeFile(join(module, 'index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n")
    const preview = await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder')
    if (!('revision' in preview)) throw Error('Expected operation preview revision')
    await generateOperation(root, 'orders', 'approveOrder', 'orders:approveOrder', preview.revision)
    const execution = spawnSync('bun', ['test', join(module, 'operations/approveOrder.test.ts')], { cwd: root, encoding: 'utf8' })
    expect(execution.status, execution.stderr + execution.stdout).toBe(0)
    expect(execution.stdout + execution.stderr).toMatch(/1 pass/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('previews and registers typed Dashboard pages and widgets in the browser entry', async () => {
  const root = await mkdtemp(join(process.cwd(), '.aonida-dashboard-members-'))
  const module = join(root, 'modules/orders')
  try {
    await mkdir(module, { recursive: true })
    await writeFile(join(module, 'index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n")
    for (const [kind, name, collection, directory] of [
      ['page', 'inventory', 'pages', 'pages'],
      ['widget', 'salesSummary', 'widgets', 'widgets'],
    ] as const) {
      const preview = await generateDashboardMember(root, kind, 'orders', name)
      expect(preview).toMatchObject({ status: 'new', name: `orders.${name}` })
      if (kind === 'page') expect(await readdir(join(module, 'dashboard')).catch(() => [])).toEqual([])
      await generateDashboardMember(root, kind, 'orders', name, preview.revision)
      const target = join(module, 'dashboard', directory, `${name}.tsx`)
      const generated = await import(pathToFileURL(target).href)
      expect(generated.default).toBeDefined()
      const registration = await readFile(join(module, 'dashboard/index.tsx'), 'utf8')
      expect(registration).toContain(`${collection}: [${name[0]!.toUpperCase()}${name.slice(1)}]`)
      const browserEntry = await import(`${pathToFileURL(join(module, 'dashboard/index.tsx')).href}?${kind}`)
      expect(browserEntry.default.id).toBe('orders')
      expect(browserEntry.default.module).toBe('orders')
      expect(browserEntry.default[collection][0]).toBe(generated.default)
      expect((await generateDashboardMember(root, kind, 'orders', name)).status).toBe('unchanged')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('previews typed email and storage providers without activating them', async () => {
  const root = await mkdtemp(join(process.cwd(), '.aonida-providers-'))
  try {
    for (const kind of ['email', 'storage'] as const) {
      const preview = await generateProvider(root, kind, kind)
      expect(preview).toMatchObject({ status: 'new', kind, registration: { status: 'manual' } })
      expect(await readdir(join(root, 'providers')).catch(() => [])).toEqual(kind === 'email' ? [] : ['email.ts'])
      await generateProvider(root, kind, kind, preview.revision)
      const provider = await import(pathToFileURL(join(root, 'providers', `${kind}.ts`)).href)
      expect(provider.default).toBeDefined()
      if (kind === 'email') expect(provider.default.delivers).toBe(false)
      expect((await generateProvider(root, kind, kind)).status).toBe('unchanged')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('provider previews disclose only registration edits and resume interrupted registration', async () => {
  const root = await mkdtemp(join(process.cwd(), '.aonida-provider-config-'))
  try {
    const config = join(root, 'app.config.ts')
    const sentinel = 'synthetic-source-secret'
    const source = `import { Config } from 'aonida'\nexport default Config({ modules: [], authentication: { secret: '${sentinel}' } })\n`
    await writeFile(config, source)
    const preview = await generateProvider(root, 'email', 'mailbox')
    expect(preview.registration.status).toBe('update')
    expect(preview.edits?.map(edit => edit.text).join('')).toContain("import MailboxProvider from './providers/mailbox.js'")
    expect(preview.edits?.map(edit => edit.text).join('')).toContain('providers: { email: MailboxProvider }')
    expect(JSON.stringify(preview)).not.toContain(sentinel)
    expect(await readdir(root)).toEqual(['app.config.ts'])

    await mkdir(join(root, 'providers'))
    await writeFile(join(root, 'providers/mailbox.ts'), preview.files[0]!.content!)
    await expect(generateProvider(root, 'email', 'mailbox', preview.revision)).rejects.toThrow('Stale')
    expect(await readFile(config, 'utf8')).toBe(source)
    const resumed = await generateProvider(root, 'email', 'mailbox')
    expect(resumed.status).toBe('resume')
    expect(await generateProvider(root, 'email', 'mailbox', resumed.revision)).toMatchObject({ status: 'created' })
    const registered = await readFile(config, 'utf8')
    expect(registered).toContain('providers: { email: MailboxProvider }')
    expect(registered).toContain(sentinel)
    expect((await generateProvider(root, 'email', 'mailbox')).registration.status).toBe('unchanged')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
