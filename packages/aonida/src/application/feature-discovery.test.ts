import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test } from 'vite-plus/test'
import { writeFeatureManifest, writeFeatureManifestTo } from './feature-discovery.js'
import { dashboardModules } from './dashboard-build.js'
import type { FeatureDiscovery, FeatureManifest } from './feature-discovery.js'

const defaults = ['content', 'auth', 'taxonomy', 'media', 'localization', 'jobs', 'notifications', 'comments', 'content-transfer']
  .map(name => ({ owner: 'module:' + name, kind: 'dashboard', name: 'dashboard', environment: 'browser', source: 'aonida/dashboard/modules/' + name }))

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

const repositoryRoot = resolve(import.meta.dirname, '../../../..')

function runDiscovery<T>(operation: string, input: unknown): T {
  const program = [
    "import { discoverFeatures, registeredModuleRoots } from './packages/aonida/src/application/feature-discovery.ts'",
    'const input = JSON.parse(process.env.AONIDA_FEATURE_INPUT!)',
    operation,
  ].join('\n')
  const output = execFileSync('bun', ['-e', program], {
    cwd: repositoryRoot,
    env: { ...process.env, AONIDA_FEATURE_INPUT: JSON.stringify(input) },
    encoding: 'utf8',
  })
  return JSON.parse(output) as T
}

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'aonida-features-'))
  roots.push(root)
  await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nexport default Config({})\n")
  return root
}

test('discovers only app and explicitly registered local module companions with stable owner channels', async () => {
  const root = await project()
  await mkdir(join(root, 'modules/editorial/dashboard/i18n'), { recursive: true })
  await mkdir(join(root, 'modules/editorial/notifications/emails/i18n'), { recursive: true })
  await mkdir(join(root, 'modules/editorial/notifications/sms/i18n'), { recursive: true })
  await mkdir(join(root, 'modules/unregistered/dashboard'), { recursive: true })
  await writeFile(join(root, 'dashboard.tsx'), 'export default {}')
  await writeFile(join(root, 'modules/editorial/index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })\n")
  await writeFile(join(root, 'modules/editorial/dashboard/index.tsx'), 'export default {}')
  await writeFile(join(root, 'modules/editorial/dashboard/i18n/en.ts'), 'export default {}')
  await writeFile(join(root, 'modules/editorial/notifications/emails/i18n/en.ts'), 'export default {}')
  await writeFile(join(root, 'modules/editorial/notifications/sms/i18n/pl.ts'), 'export default {}')
  await writeFile(join(root, 'modules/unregistered/index.ts'), "throw new Error('must not evaluate')")
  await writeFile(join(root, 'modules/unregistered/dashboard/index.tsx'), 'export default {}')
  await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nimport Editorial from './modules/editorial/index.js'\nexport default Config({ modules: [Editorial] })\n")
  const discoveryInput = { root, source: join(root, 'app.config.ts'), config: { modules: [{ name: 'editorial' }] } }
  const result = runDiscovery<{ manifest: { entries: unknown[] } }>('console.log(JSON.stringify(await discoverFeatures(input)))', discoveryInput)
  expect(runDiscovery<string[]>('console.log(JSON.stringify(await registeredModuleRoots(input)))', join(root, 'app.config.ts')))
    .toEqual([join(root, 'modules/editorial')])
  expect(result.manifest.entries).toEqual([...defaults,
    { owner: 'application', kind: 'dashboard', name: 'dashboard', environment: 'browser', source: 'dashboard.tsx' },
    { owner: 'module:editorial', kind: 'dashboard', name: 'dashboard', environment: 'browser', source: 'modules/editorial/dashboard/index.tsx' },
    { owner: 'module:editorial', kind: 'translation', name: 'en', environment: 'browser', source: 'modules/editorial/dashboard/i18n/en.ts', channel: 'dashboard' },
    { owner: 'module:editorial', kind: 'translation', name: 'en', environment: 'server', source: 'modules/editorial/notifications/emails/i18n/en.ts', channel: 'email' },
    { owner: 'module:editorial', kind: 'translation', name: 'pl', environment: 'server', source: 'modules/editorial/notifications/sms/i18n/pl.ts', channel: 'sms' },
  ])
})

test('explicit app dashboard entry takes precedence over conventional fallback', async () => {
  const root = await project()
  await writeFile(join(root, 'dashboard.tsx'), 'export default { name: "fallback" }')
  await writeFile(join(root, 'custom.tsx'), 'export default { name: "configured" }')
  const result = runDiscovery<{ manifest: { entries: unknown[] } }>('console.log(JSON.stringify(await discoverFeatures(input)))', {
    root, source: join(root, 'app.config.ts'), config: { dashboard: { entry: './custom.tsx' } },
  })
  expect(result.manifest.entries).toEqual([...defaults, { owner: 'application', kind: 'dashboard', name: 'dashboard', environment: 'browser', source: 'custom.tsx' }])
})

test('incremental add, rename and delete resolve to the same bytes as a clean scan', async () => {
  const root = await project()
  await mkdir(join(root, 'modules/editorial/dashboard/i18n'), { recursive: true })
  await writeFile(join(root, 'modules/editorial/index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })")
  await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nimport Editorial from './modules/editorial/index.js'\nexport default Config({ modules: [Editorial] })\n")
  const scan = () => runDiscovery<{ manifest: FeatureManifest }>('console.log(JSON.stringify(await discoverFeatures(input)))', {
    root, source: join(root, 'app.config.ts'), config: { modules: [{ name: 'editorial' }] },
  })
  expect(scan().manifest.entries).toEqual(defaults)
  await writeFile(join(root, 'modules/editorial/dashboard/index.tsx'), 'export default {}')
  await writeFile(join(root, 'modules/editorial/dashboard/i18n/en.ts'), 'export default {}')
  expect(scan().manifest.entries).toHaveLength(defaults.length + 2)
  await rename(join(root, 'modules/editorial/dashboard/i18n/en.ts'), join(root, 'modules/editorial/dashboard/i18n/pl.ts'))
  await rm(join(root, 'modules/editorial/dashboard/index.tsx'))
  const incremental = scan().manifest
  expect(incremental.entries).toEqual([...defaults, { owner: 'module:editorial', kind: 'translation', name: 'pl', environment: 'browser', source: 'modules/editorial/dashboard/i18n/pl.ts', channel: 'dashboard' }])
  await writeFeatureManifestTo(join(root, '.aonida/features.json'), incremental)
  const clean = scan().manifest
  expect(await readFile(join(root, '.aonida/features.json'), 'utf8')).toBe(`${JSON.stringify(clean, null, 2)}\n`)
})

test('removing a registered owner removes its feature entries and watch root from the next generation', async () => {
  const root = await project()
  const owner = join(root, 'modules/editorial')
  await mkdir(join(owner, 'dashboard/i18n'), { recursive: true })
  await writeFile(join(owner, 'index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })")
  await writeFile(join(owner, 'dashboard/index.tsx'), 'export default {}')
  await writeFile(join(owner, 'dashboard/i18n/en.ts'), 'export default {}')
  const source = join(root, 'app.config.ts')
  const configure = (enabled: boolean) => writeFile(source, enabled
    ? "import { Config } from 'aonida'\nimport Editorial from './modules/editorial/index.js'\nexport default Config({ modules: [Editorial] })"
    : "import { Config } from 'aonida'\nexport default Config({ modules: [] })")
  const scan = (enabled: boolean) => {
    const input = { root, source, config: { modules: enabled ? [{ name: 'editorial' }] : [] } }
    return {
      manifest: runDiscovery<FeatureManifest>('console.log(JSON.stringify((await discoverFeatures(input)).manifest))', input),
      roots: runDiscovery<string[]>('console.log(JSON.stringify(await registeredModuleRoots(input)))', source),
    }
  }
  await configure(true)
  expect(scan(true)).toMatchObject({
    manifest: { entries: [...defaults, { owner: 'module:editorial', kind: 'dashboard', name: 'dashboard', environment: 'browser', source: 'modules/editorial/dashboard/index.tsx' }, { owner: 'module:editorial', kind: 'translation', name: 'en', environment: 'browser', source: 'modules/editorial/dashboard/i18n/en.ts', channel: 'dashboard' }] },
    roots: [owner],
  })

  await configure(false)
  const removed = scan(false)
  expect(removed.manifest.entries).toEqual(defaults)
  expect(removed.roots).toEqual([])
  const manifestPath = join(root, '.aonida/features.json')
  await writeFeatureManifestTo(manifestPath, removed.manifest)
  expect(JSON.parse(await readFile(manifestPath, 'utf8'))).toEqual(removed.manifest)
})

test('package consumer companion paths remain package-relative and browser/server entries stay separated', async () => {
  const root = await project()
  const packageRoot = join(root, 'node_modules/@demo/editorial')
  await mkdir(join(packageRoot, 'dashboard/i18n'), { recursive: true })
  await mkdir(join(packageRoot, 'src'), { recursive: true })
  await mkdir(join(packageRoot, 'notifications/emails/i18n'), { recursive: true })
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@demo/editorial', exports: { '.': {
    types: './types.d.ts', import: './src/index.js',
  } } }))
  await writeFile(join(packageRoot, 'types.d.ts'), 'declare const editorial: unknown\nexport default editorial\n')
  await writeFile(join(packageRoot, 'src/index.js'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })")
  await writeFile(join(packageRoot, 'dashboard/index.tsx'), 'export default {}')
  await writeFile(join(packageRoot, 'dashboard/i18n/en.ts'), 'export default {}')
  await writeFile(join(packageRoot, 'notifications/emails/i18n/en.ts'), 'export default {}')
  await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nimport Editorial from '@demo/editorial'\nexport default Config({ modules: [Editorial] })\n")
  const discoveryInput = { root, source: join(root, 'app.config.ts'), config: { modules: [{ name: 'editorial' }] } }
  const result = runDiscovery<FeatureDiscovery>(
    'console.log(JSON.stringify(await discoverFeatures(input)))', discoveryInput,
  )
  const host = dashboardModules(result)
  expect(host.sources).toEqual([...defaults.map(entry => entry.source), 'package:@demo/editorial#dashboard/index.tsx'])
  expect(host.featureImports).toContain(JSON.stringify(join(packageRoot, 'dashboard/index.tsx')))
  expect(host.featureImports).not.toMatch(/notifications\/emails|src\/index/)
  const disabled = runDiscovery<FeatureDiscovery>('console.log(JSON.stringify(await discoverFeatures(input)))', {
    ...discoveryInput, config: { modules: [{ name: 'editorial', enabled: false }] },
  })
  expect(dashboardModules(disabled).featureImports).not.toContain('@demo/editorial')
  expect(dashboardModules(result)).toEqual(host)
  expect(result.manifest.entries.map(({ source, environment }) => [source, environment])).toEqual([
    ...defaults.map(entry => [entry.source, entry.environment]),
    ['package:@demo/editorial#dashboard/index.tsx', 'browser'],
    ['package:@demo/editorial#dashboard/i18n/en.ts', 'browser'],
    ['package:@demo/editorial#notifications/emails/i18n/en.ts', 'server'],
  ])
  expect(result.manifest.entries.every(({ source }) => !source.startsWith('/') && !source.includes(root))).toBe(true)
  expect(runDiscovery<string[]>('console.log(JSON.stringify(await registeredModuleRoots(input)))', join(root, 'app.config.ts')))
    .toEqual([packageRoot])
})

test('malformed or dynamic module declarations leave root watching available for repair', async () => {
  const root = await project()
  await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nexport default Config({ modules: [\n")
  expect(runDiscovery<string[]>('console.log(JSON.stringify(await registeredModuleRoots(input)))', join(root, 'app.config.ts'))).toEqual([])
  await writeFile(join(root, 'app.config.ts'), [
    "import { Config } from 'aonida'",
    "import Editorial from './modules/editorial/index.js'",
    'const modules = [Editorial]',
    'export default Config({ modules })',
  ].join('\n'))
  expect(runDiscovery<string[]>('console.log(JSON.stringify(await registeredModuleRoots(input)))', join(root, 'app.config.ts'))).toEqual([])
})

test('spreads and computed module properties are ignored as ambiguous registration layouts', async () => {
  const root = await project()
  await writeFile(join(root, 'modules.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })")
  await writeFile(join(root, 'app.config.ts'), [
    "import { Config } from 'aonida'",
    "import Editorial from './modules.js'",
    'const extra = { modules: [] }',
    'export default Config({ modules: [Editorial], ...extra })',
  ].join('\n'))
  expect(runDiscovery<string[]>('console.log(JSON.stringify(await registeredModuleRoots(input)))', join(root, 'app.config.ts'))).toEqual([])
})

test('generation is deterministic, atomic, and preserves unrelated state files', async () => {
  const root = await project()
  await mkdir(join(root, '.aonida'), { recursive: true })
  await writeFile(join(root, '.aonida', 'other.json'), '{"keep":true}')
  const manifest = { version: 1 as const, entries: [{ owner: 'application', kind: 'dashboard' as const, name: 'dashboard', environment: 'browser' as const, source: 'dashboard.tsx' }] }
  await writeFeatureManifest(root, manifest)
  const first = await readFile(join(root, '.aonida/features.json'), 'utf8')
  const firstStat = await stat(join(root, '.aonida/features.json'))
  await new Promise(resolve => setTimeout(resolve, 20))
  await writeFeatureManifest(root, manifest)
  expect((await stat(join(root, '.aonida/features.json'))).mtimeMs).toBe(firstStat.mtimeMs)
  await writeFeatureManifestTo(join(root, '.aonida/build/features.json'), manifest)
  await writeFeatureManifestTo(join(root, '.aonida/build/features.json'), manifest)
  expect(await readFile(join(root, '.aonida/build/features.json'), 'utf8')).toBe(first)
  expect(await readFile(join(root, '.aonida/other.json'), 'utf8')).toBe('{"keep":true}')
})

test('ambiguous registered module imports report owner and both source paths', async () => {
  const root = await project()
  await mkdir(join(root, 'one/dashboard'), { recursive: true })
  await mkdir(join(root, 'two/dashboard'), { recursive: true })
  await writeFile(join(root, 'one/index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })")
  await writeFile(join(root, 'two/index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'editorial' })")
  await writeFile(join(root, 'one/dashboard/index.tsx'), 'export default {}')
  await writeFile(join(root, 'two/dashboard/index.tsx'), 'export default {}')
  await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nimport One from './one/index.js'\nimport Two from './two/index.js'\nexport default Config({ modules: [One, Two] })\n")
  const discoveryInput = {
    root, source: join(root, 'app.config.ts'), config: { modules: [{ name: 'editorial' }, { name: 'editorial' }] },
  }
  expect(() => runDiscovery('await discoverFeatures(input)', discoveryInput)).toThrow(/module:editorial.*one\/dashboard\/index\.tsx.*two\/dashboard\/index\.tsx/)
})

test('ignores companion symlinks outside the registered owner', async () => {
  const root = await project()
  const owner = join(root, 'editorial')
  await mkdir(join(owner, 'dashboard'), { recursive: true })
  await mkdir(join(root, 'unregistered'))
  await writeFile(join(root, 'unregistered/index.tsx'), 'throw new Error("not registered")')
  await writeFile(join(root, 'unregistered/en.ts'), 'export default {}')
  await symlink(join(root, 'unregistered/index.tsx'), join(owner, 'dashboard/index.tsx'))
  await symlink(join(root, 'unregistered'), join(owner, 'dashboard/i18n'), 'dir')
  await writeFile(join(owner, 'index.ts'), 'export default { name: "editorial" }')
  const source = join(root, 'app.config.ts')
  await writeFile(source, "import { Config } from 'aonida'\nimport Editorial from './editorial/index.js'\nexport default Config({ modules: [Editorial] })")
  const input = { root, source, config: { modules: [{ name: 'editorial' }] } }
  expect(runDiscovery('console.log(JSON.stringify((await discoverFeatures(input)).manifest.entries))', input)).toEqual(defaults)
})

test('Dashboard activation is isolated and duplicate native owner sources fail before mounting', async () => {
  const root = await project()
  const source = join(root, 'app.config.ts')
  const owner = join(root, 'jobs')
  await mkdir(join(owner, 'dashboard'), { recursive: true })
  await writeFile(join(owner, 'index.ts'), "throw new Error('server-only sentinel')")
  await writeFile(source, "import { Config } from 'aonida'\nimport Jobs from './jobs/index.js'\nexport default Config({ modules: [Jobs] })")
  const discover = (enabled: boolean) => runDiscovery<FeatureManifest>(
    'console.log(JSON.stringify((await discoverFeatures(input)).manifest))',
    { root, source, config: { modules: [{ name: 'jobs', enabled }] } },
  )
  const active = discover(true)
  expect(discover(false).entries).toEqual(defaults.filter(entry => entry.owner !== 'module:jobs'))
  expect(active.entries).toEqual(defaults)
  await writeFile(join(owner, 'dashboard/index.tsx'), 'export default {}')
  expect(() => discover(true)).toThrow(/module:jobs.*aonida\/dashboard\/modules\/jobs.*jobs\/dashboard\/index.tsx/)
})
