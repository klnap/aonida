import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'vite-plus/test'

const root = resolve(import.meta.dirname, '../..')
const manifest = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
const workspace = manifest('.').scripts

function plan(script) {
  const [runner, ...args] = workspace[script].split(' ')
  expect(runner).toBe('nx')
  return JSON.parse(
    execFileSync(join(root, 'node_modules/.bin/nx'), [...args, '--graph=stdout'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    }),
  ).tasks
}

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
    expect(task.cache).toBe(name === '@aonida/sdk:build')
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
