import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const nx = join(root, 'node_modules/nx/dist/bin/nx.js')
export const scenarios = {
  'sdk-build': { command: () => [process.execPath, nx, 'run', '@aonida/sdk:build'] },
  lint: { command: () => [process.execPath, nx, 'run', '@aonida/sdk:lint'] },
  typecheck: { command: () => [process.execPath, nx, 'run', '@aonida/sdk:typecheck'] },
  test: { command: () => [process.execPath, nx, 'run', '@aonida/sdk:test'] },
  'full-build': { full: true },
  auth: { affected: ['packages/modules/auth/access-management.test.ts'] },
  dashboard: { affected: ['packages/aonida/src/dashboard/app/dashboard.tsx'] },
  playground: { affected: ['apps/playground/modules/example/index.ts'] },
  shared: { affected: ['packages/aonida/src/contracts/actor.ts'] },
  contract: { affected: ['packages/sdk/src/contracts.ts'] },
  framework: { affected: ['packages/aonida/src/index.ts'] },
  'no-change': { affected: [] },
}

export function parseOptions(argv) {
  const values = { scenario: [], repeat: 3, worktree: undefined, output: undefined }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--scenario' && argv[index + 1]) values.scenario.push(argv[++index])
    else if (arg.startsWith('--scenario=')) values.scenario.push(arg.slice(11))
    else if (arg === '--repeat' && argv[index + 1]) values.repeat = Number(argv[++index])
    else if (arg.startsWith('--repeat=')) values.repeat = Number(arg.slice(9))
    else if (arg === '--worktree' && argv[index + 1]) values.worktree = resolve(argv[++index])
    else if (arg.startsWith('--worktree=')) values.worktree = resolve(arg.slice(11))
    else if (arg === '--output' && argv[index + 1]) values.output = resolve(argv[++index])
    else if (arg.startsWith('--output=')) values.output = resolve(arg.slice(9))
    else throw Error(`Unknown or incomplete option: ${arg}`)
  }
  if (!Number.isSafeInteger(values.repeat) || values.repeat < 1 || values.repeat > 20)
    throw Error('--repeat must be an integer from 1 to 20')
  if (!values.scenario.length) throw Error('Select at least one --scenario')
  for (const scenario of values.scenario)
    if (!Object.hasOwn(scenarios, scenario)) throw Error(`Unknown scenario: ${String(scenario)}`)
  if (values.scenario.some((name) => scenarios[name].full) && !values.worktree)
    throw Error('full-build requires --worktree pointing to a disposable clean checkout')
  return values
}

export function summarize(durations) {
  if (!durations.length || durations.some((value) => !Number.isFinite(value) || value < 0))
    throw Error('Expected nonnegative finite durations')
  const ordered = [...durations].sort((a, b) => a - b)
  const median =
    ordered.length % 2
      ? ordered[(ordered.length - 1) / 2]
      : (ordered[ordered.length / 2 - 1] + ordered[ordered.length / 2]) / 2
  const p95Index = Math.ceil(ordered.length * 0.95) - 1
  const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length
  const variance = durations.reduce((sum, value) => sum + (value - mean) ** 2, 0) / durations.length
  return {
    count: durations.length,
    medianMs: median,
    meanMs: mean,
    standardDeviationMs: Math.sqrt(variance),
    ...(ordered.length >= 20 ? { p95Ms: ordered[p95Index] } : {}),
    minMs: ordered[0],
    maxMs: ordered.at(-1),
  }
}

function run(command, cwd, env = process.env) {
  const started = process.hrtime.bigint()
  const result = spawnSync(command[0], command.slice(1), {
    cwd,
    env: { ...env, NX_DAEMON: 'false', NX_TUI: 'false', FORCE_COLOR: '0' },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  const durationMs = Number(process.hrtime.bigint() - started) / 1e6
  if (result.error) throw result.error
  if (result.status !== 0)
    throw Error(
      `Benchmark command failed (${result.status ?? result.signal}): ${command.join(' ')}\n${result.stderr}`,
    )
  const output = result.stdout + result.stderr
  const cache = output.match(/Cache:\s+(\d+)\/(\d+) hit/)
  return {
    durationMs,
    tasks: output.match(/NX\s+\d+ tasks?:[^\n]*/)?.[0]?.trim(),
    cache: cache ? { hits: Number(cache[1]), total: Number(cache[2]) } : undefined,
  }
}

function verifyWorktree(worktree) {
  if (!lstatSync(worktree).isDirectory()) throw Error('Benchmark worktree must be a directory')
  if (worktree === root) throw Error('Use a disposable checkout, not the current workspace')
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: worktree,
    encoding: 'utf8',
  })
  if (top.status !== 0 || resolve(top.stdout.trim()) !== worktree)
    throw Error('Benchmark path must be the root of a Git worktree')
  const git = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: worktree,
    encoding: 'utf8',
  })
  if (git.status !== 0) throw Error('Benchmark path is not a Git worktree')
  if (git.stdout.trim()) throw Error('Benchmark worktree must be clean')
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: worktree,
    encoding: 'utf8',
  })
  const own = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (
    common.status !== 0 ||
    own.status !== 0 ||
    common.stdout !== own.stdout ||
    !lstatSync(join(worktree, '.git')).isFile()
  )
    throw Error('Use a linked worktree of this repository')
  if (!existsSync(join(worktree, 'node_modules', 'nx', 'dist', 'bin', 'nx.js')))
    throw Error('Install dependencies in the disposable worktree first')
}

async function measure(name, spec, options) {
  if (spec.affected) {
    const { discover } = await import(pathToFileURL(join(root, 'tooling/maintainers/affected.mjs')))
    const durations = []
    let result
    for (let repetition = 0; repetition < options.repeat; repetition++) {
      const started = process.hrtime.bigint()
      result = discover({ paths: spec.affected })
      durations.push(Number(process.hrtime.bigint() - started) / 1e6)
    }
    return {
      scenario: name,
      kind: 'affected-preview',
      repetitions: options.repeat,
      selectedTasks: result.tasks.map((task) => task.id),
      checks: result.checks.map((check) => check.reason),
      fallback: result.fallback?.reason,
      summary: summarize(durations),
    }
  }
  const cwd = spec.full ? options.worktree : root
  if (spec.full) verifyWorktree(cwd)
  const durations = []
  const coldDurations = []
  const runs = []
  for (let repetition = 0; repetition < options.repeat; repetition++) {
    if (spec.full) {
      const directory = join(cwd, '.nx', 'benchmark')
      mkdirSync(directory, { recursive: true })
      const env = { ...process.env, NX_CACHE_DIRECTORY: mkdtempSync(join(directory, 'full-')) }
      const cold = run(['bun', 'run', 'build'], cwd, env)
      const warm = run(['bun', 'run', 'build'], cwd, env)
      coldDurations.push(cold.durationMs)
      durations.push(warm.durationMs)
      runs.push({ cold, warm })
    } else {
      const result = run(spec.command(), cwd)
      durations.push(result.durationMs)
      runs.push(result)
    }
  }
  return {
    scenario: name,
    kind: spec.full ? 'full-build' : 'target',
    summary: summarize(durations),
    ...(spec.full ? { coldSummary: summarize(coldDurations) } : {}),
    runs,
  }
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseOptions(argv)
  const results = []
  for (const name of options.scenario) results.push(await measure(name, scenarios[name], options))
  const report = {
    version: 1,
    generatedAt: new Date().toISOString(),
    toolchain: {
      node: process.version,
      bun: spawnSync('bun', ['--version'], { encoding: 'utf8' }).stdout.trim(),
    },
    results,
  }
  const text = JSON.stringify(report, null, 2) + '\n'
  if (options.output)
    await import('node:fs/promises').then((fs) =>
      fs.writeFile(options.output, text, { flag: 'wx' }),
    )
  else process.stdout.write(text)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main()
  } catch (error) {
    console.error(`nx-benchmark: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
