import { execFileSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { expect, test } from 'vite-plus/test'

const root = resolve(import.meta.dirname, '../..')
const manifest = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
const workspace = manifest('.').scripts

function plan(script) {
  const [runner, guard, ...args] = workspace[script].split(' ')
  expect([runner, guard]).toEqual(['node', 'tooling/maintainers/workspace-build.mjs'])
  return JSON.parse(
    execFileSync(join(root, 'node_modules/.bin/nx'), [...args, '--graph=stdout'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    }),
  ).tasks
}

const independentCompilers = new Set([
  '@aonida/modules',
  '@aonida/cli',
  '@aonida/mcp',
  '@aonida/jobs-bullmq',
  '@aonida/email-smtp',
  '@aonida/storage-local',
  '@aonida/storage-sanity',
  '@aonida/storage-s3',
  '@aonida/translation-deepl',
])
test('root tooling excludes transient declarations during parallel SDK packing', () => {
  expect(JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).exclude).toContain('**/dist')
})

const full = plan('build')
const dependencies = (graph, task) => graph.dependencies[task].map(({ id }) => id)

test('distribution builds retain the workspace prerequisite graph without building the Playground', () => {
  const packages = plan('build:packages')
  expect(dependencies(full, '@aonida/playground:build')).toContain('aonida:build')
  expect(packages.tasks['@aonida/playground:build']).toBeUndefined()
  expect(packages.tasks['create-aonida:build']).toBeDefined()
  expect(dependencies(packages, 'aonida:build')).toContain('@aonida/jobs-bullmq:build')
  expect(dependencies(packages, 'aonida:build:contracts')).toContain('@aonida/sdk:build')
  for (const [name, task] of Object.entries(full.tasks)) {
    if (name !== '@aonida/playground:build') {
      expect(packages.tasks[name]).toEqual(task)
      expect(packages.dependencies[name]).toEqual(full.dependencies[name])
    }
    expect(task.cache).toBe(
      name === '@aonida/sdk:build' || independentCompilers.has(task.target.project),
    )
  }
})

test('the full build checks both projects strictly before omitting duplicate no-emit passes', () => {
  expect(workspace.typecheck).toBe('bun run typecheck:prepare && bun run typecheck:built')
  const checks = [workspace['typecheck:prepare'], workspace['typecheck:built']].flatMap((part) =>
    part.split(' && '),
  )
  expect(checks[0]).toBe('bun run build')
  expect(manifest('apps/playground').scripts.typecheck).toBe(
    'bun run content:typegen && tsc -p tsconfig.json --noEmit',
  )
  expect(dependencies(full, '@aonida/jobs-bullmq:build')).toContain('aonida:compile')
  for (const name of ['aonida:compile', '@aonida/jobs-bullmq:build']) {
    const cwd = full.tasks[name].projectRoot
    const { name: packageName, scripts: project } = manifest(cwd)
    expect(checks).not.toContain(`bun run --filter ${packageName} typecheck`)
    const compile = project.typecheck.replace(/ --noEmit$/, '')
    expect(compile).toBe('tsc -p tsconfig.json')
    expect(project.build.split(' && ')).toContain(compile)
    const { compilerOptions } = JSON.parse(
      execFileSync(
        process.execPath,
        [join(root, 'node_modules/typescript/bin/tsc'), '--showConfig'],
        {
          cwd: join(root, cwd),
          encoding: 'utf8',
        },
      ),
    )
    expect(compilerOptions.strict).toBe(true)
    expect(compilerOptions.noCheck).not.toBe(true)
    expect(compilerOptions.noEmit).not.toBe(true)
  }
  expect(checks).toEqual(
    expect.arrayContaining([
      'bun run --filter @aonida/sdk typecheck',
      'bun run --filter @aonida/playground content:typegen',
      'tsc -p apps/playground/tsconfig.json --noEmit',
      'bun run --filter @aonida/modules typecheck',
      'tsc -p packages/aonida/tsconfig.consumer.json',
      'tsc -p packages/aonida/tsconfig.registered.json',
      'bun run --filter @aonida/web typecheck',
    ]),
  )
})

test('SDK inputs track tools and focused module suites stay uncached', () => {
  const show = (name) =>
    JSON.parse(
      execFileSync(join(root, 'node_modules/.bin/nx'), ['show', 'project', name, '--json'], {
        cwd: root,
        encoding: 'utf8',
      }),
    ).targets
  const inputs = JSON.parse(
    execFileSync(
      join(root, 'node_modules/.bin/nx'),
      ['show', 'target', '@aonida/sdk:build', 'inputs', '--json'],
      { cwd: root, encoding: 'utf8' },
    ),
  )
  expect(inputs.environment).toEqual(
    expect.arrayContaining(['NODE_ENV', 'CI', 'TZ', 'BUN_ENV', 'NODE_OPTIONS', 'LANG']),
  )
  expect(inputs.files).toEqual(
    expect.arrayContaining([
      'bun.lock',
      'packages/sdk/src/index.ts',
      'packages/sdk/tsconfig.json',
      'tsconfig.json',
    ]),
  )
  expect(inputs.files).not.toContain('packages/sdk/README.md')
  const sdk = show('@aonida/sdk')
  expect(sdk.build).toMatchObject({
    cache: true,
    outputs: ['{projectRoot}/dist'],
    inputs: ['sdkBuild'],
  })
  expect(
    Object.keys(sdk)
      .filter((name) => sdk[name].cache)
      .sort(),
  ).toEqual(['build', 'lint', 'test', 'typecheck'])
  expect(sdk.prepublishOnly).toBeUndefined()
  const playground = show('@aonida/playground')
  expect(Object.keys(playground).sort()).toEqual(['build', 'content:typegen', 'lint', 'typecheck'])
  const modules = show('@aonida/modules')
  for (const name of ['auth', 'content', 'jobs', 'notifications', 'workflows']) {
    const target = modules['test:' + name]
    expect(target.options.command).toContain('packages/modules/' + name + '/')
    expect(target.cache).not.toBe(true)
  }
}, 30000)

test('Nx discovers each Bun workspace and caches only isolated tasks', () => {
  const { nodes, dependencies } = JSON.parse(
    execFileSync(
      join(root, 'node_modules/.bin/nx'),
      ['run-many', '-t', 'build', '--graph=stdout'],
      { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    ),
  ).graph
  const files = globSync(
    manifest('.').workspaces.map((pattern) => pattern + '/package.json'),
    { cwd: root },
  )
  const projects = files.map((file) => dirname(file).replaceAll('\\', '/'))
  expect(Object.keys(nodes).sort()).toEqual(projects.map((dir) => manifest(dir).name).sort())
  for (const dir of projects) {
    const { name, dependencies: runtime, devDependencies, peerDependencies } = manifest(dir)
    const { root: projectRoot, targets } = nodes[name].data
    expect(projectRoot).toBe(dir)
    const tags = nodes[name].data.tags
    if (dir.startsWith('packages/')) expect(tags).toContain('type:package')
    if (tags.includes('type:package')) {
      for (const { target } of dependencies[name]) {
        if (!nodes[target]) continue
        expect(nodes[target].data.tags, name).not.toContain('type:app')
        expect(name).not.toBe('@aonida/sdk')
      }
    }
    const allowed =
      name === '@aonida/sdk'
        ? ['build', 'lint', 'test', 'typecheck']
        : independentCompilers.has(name)
          ? targets.typecheck
            ? ['build', 'typecheck']
            : ['build']
          : []
    expect(
      Object.keys(targets)
        .filter((key) => targets[key].cache)
        .sort(),
      name,
    ).toEqual(allowed)
    if (independentCompilers.has(name)) {
      expect(targets.build).toMatchObject({ inputs: ['compiler'], outputs: ['{projectRoot}/dist'] })
      expect(manifest(dir).scripts.build).toBe('rm -rf dist && tsc -p tsconfig.json')
    }
    for (const dep of Object.keys({ ...runtime, ...devDependencies, ...peerDependencies })) {
      if (nodes[dep])
        expect(
          dependencies[name].map((edge) => edge.target),
          name,
        ).toContain(dep)
    }
  }
}, 30000)
