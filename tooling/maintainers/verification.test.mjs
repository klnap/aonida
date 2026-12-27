import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'vite-plus/test'

const root = resolve(import.meta.dirname, '../..')
const manifest = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
const workspace = manifest('.').scripts

function plan(script) {
  const [runner, command, target] = workspace[script].split(' ')
  expect([runner, command]).toEqual(['vp', 'run'])
  return JSON.parse(
    execFileSync(join(root, 'node_modules/.bin/vp'), ['run', '--dry-run', '--json', target], {
      cwd: root,
      encoding: 'utf8',
    }),
  ).plan
}

test('distribution builds retain the workspace prerequisite graph without building the Playground', () => {
  const full = plan('build')
  const packages = plan('build:packages')
  expect(full['build:workspace'].dependsOn).toEqual(
    expect.arrayContaining(['build:playground', 'build:bullmq']),
  )
  expect(full['build:playground'].dependsOn).toContain('build:framework')
  expect(packages['build:playground']).toBeUndefined()
  expect(packages['build:distributions'].steps).toEqual(full['build:workspace'].steps)
  expect(packages['build:distributions'].dependsOn).toContain('build:bullmq')
  for (const [name, task] of Object.entries(full)) {
    if (!['build:workspace', 'build:playground'].includes(name))
      expect(packages[name]).toEqual(task)
    for (const step of task.steps) expect(step.cache.status).toBe('disabled')
  }
})

test('the full build checks both projects strictly before omitting duplicate no-emit passes', () => {
  const graph = plan('build')
  expect(workspace.typecheck).toBe('bun run typecheck:prepare && bun run typecheck:built')
  const checks = [workspace['typecheck:prepare'], workspace['typecheck:built']].flatMap((part) =>
    part.split(' && '),
  )
  expect(checks[0]).toBe('bun run build')
  expect(manifest('apps/playground').scripts.typecheck).toBe(
    'bun run content:typegen && tsc -p tsconfig.json --noEmit',
  )
  expect(graph['build:bullmq'].dependsOn).toContain('build:framework')
  for (const name of ['build:framework', 'build:bullmq']) {
    const { cwd, args } = graph[name].steps[0]
    expect(args).toEqual(['run', 'build'])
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
