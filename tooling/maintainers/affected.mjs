import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { collectChangedPaths, checksForPaths } from './check-fast.mjs'
import { parseArgs } from 'node:util'

const root = resolve(import.meta.dirname, '../..')
const nx = resolve(root, 'node_modules/.bin/nx')
const fullTargets = ['build', 'test', 'lint', 'typecheck']
const moduleTestAreas = ['auth', 'content', 'jobs', 'notifications', 'workflows']

function git(args, trim = true) {
  const value = execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return trim ? value.trim() : value
}

export function parseArguments(argv) {
  const revision = { type: 'string', multiple: true }
  const { values } = parseArgs({
    args: argv,
    options: {
      base: revision,
      head: revision,
      plan: { type: 'boolean' },
      json: { type: 'boolean' },
      full: { type: 'boolean' },
    },
  })
  const result = { ...values }
  for (const key of ['base', 'head']) {
    if (!values[key]) continue
    if (values[key].length !== 1 || !values[key][0])
      throw Error('Expected exactly one revision for --' + key)
    result[key] = values[key][0]
  }
  if (result.full && (result.base || result.head))
    throw Error('--full cannot be combined with a Git range.')
  if (result.head && !result.base) throw Error('--head requires --base.')
  return result
}

export function resolveChangedPaths(options) {
  if (options.full) return { paths: [], fallback: 'Full verification requested.' }
  if (git(['rev-parse', '--is-shallow-repository']) === 'true')
    return { paths: [], fallback: 'Shallow history requires full checks.' }
  if (options.base) {
    let base, head
    try {
      base = git(['rev-parse', '--verify', '--end-of-options', `${options.base}^{commit}`])
      head = git([
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${options.head ?? 'HEAD'}^{commit}`,
      ])
    } catch {
      return { paths: [], fallback: 'Requested Git base or head is unavailable.' }
    }
    if (head !== git(['rev-parse', 'HEAD']))
      throw Error('Explicit head must match the checked-out revision.')
    if (git(['status', '--porcelain', '--untracked-files=all']))
      throw Error('Explicit base/head requires a clean checkout.')
    try {
      base = git(['merge-base', base, head])
    } catch {
      return { paths: [], fallback: 'No shared history.' }
    }
    const committed = git(['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`], false)
    return {
      base,
      head,
      explicit: true,
      paths: collectChangedPaths({ base, committed, tracked: '', untracked: '' }),
    }
  }
  let base, head
  try {
    base = git(['merge-base', 'origin/main', 'HEAD'])
    head = git(['rev-parse', 'HEAD'])
  } catch {
    return { paths: [], fallback: 'origin/main or its merge base is unavailable.' }
  }
  const committed = git(['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`], false)
  const staged = git(['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD'], false)
  const unstaged = git(['diff', '--name-only', '--no-renames', '-z', 'HEAD'], false)
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], false)
  return {
    base,
    head,
    explicit: false,
    paths: collectChangedPaths({ base, committed, tracked: staged + unstaged, untracked }),
  }
}

const env = () => ({ ...process.env, NX_DAEMON: 'false', NX_TUI: 'false', FORCE_COLOR: '0' })
function nxArgs(targets, all) {
  return [
    all ? 'run-many' : 'affected',
    '--targets=' + targets.join(','),
    all ? '--all' : '--stdin',
  ]
}

function graphFor(paths, selectedTargets, all = false) {
  const command = [...nxArgs(selectedTargets, all), '--graph=stdout']
  const result = spawnSync(nx, command, {
    cwd: root,
    encoding: 'utf8',
    env: env(),
    input: all ? undefined : `${paths.join('\n')}\n`,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw Error(`Nx task discovery failed (${result.status ?? result.signal}).`)
  let value
  try {
    value = JSON.parse(result.stdout)
  } catch {
    throw Error('Nx returned an invalid task graph.')
  }
  if (
    !value?.graph?.nodes ||
    !value?.tasks?.tasks ||
    !value?.tasks?.dependencies ||
    (all && !Object.keys(value.tasks.tasks).length)
  )
    throw Error('Nx returned an incomplete task graph.')
  return value
}

function owner(path, nodes) {
  return Object.entries(nodes)
    .map(([name, project]) => ({ name, root: project.data?.root }))
    .filter(
      (project) => project.root && (path === project.root || path.startsWith(project.root + '/')),
    )
    .sort((a, b) => b.root.length - a.root.length)[0]
}

function tasksFrom(graph) {
  return Object.keys(graph.tasks.tasks)
    .sort()
    .map((id) => ({
      id,
      project: graph.tasks.tasks[id].target.project,
      target: graph.tasks.tasks[id].target.target,
      prerequisites: (graph.tasks.dependencies[id] ?? []).map((item) => item.id).sort(),
      inputs: graph.taskPlans?.[id] ?? [],
    }))
}

function fastChecks(paths, nodes, taskIds, full) {
  if (!paths.length) return []
  const checks = checksForPaths(
    paths,
    paths.some((path) => path === 'bun.lock' || /(?:^|\/)package\.json$/.test(path)),
  )
  return checks.filter((check) => {
    const command = check.args[1]
    if (command === 'fmt' && full) return false
    if (command === 'lint') {
      check.args = check.args.filter((path, index) => {
        if (index < 2) return true
        const project = owner(path, nodes)
        return !project || !taskIds.has(project.name + ':lint')
      })
      return check.args.length > 2
    }
    const files = check.args
      .slice(2)
      .filter(
        (path) =>
          /\.[cm]?[jt]sx?$/.test(path) && !path.startsWith('--') && path !== 'coverage.config.ts',
      )
    if (!files.length || check.reason.startsWith('Management OpenAPI')) return true
    if (
      command === 'test' &&
      !files.every((path) =>
        moduleTestAreas.some(
          (area) =>
            path.startsWith('packages/modules/' + area + '/') &&
            taskIds.has('@aonida/modules:test:' + area),
        ),
      )
    )
      return true
    if (command !== 'test') return true
    return !files.every((path) => {
      const project = owner(path, nodes)
      if (!project) return false
      return !path.includes('.integration.')
    })
  })
}

export function createPlan({
  paths,
  base,
  head,
  explicit = false,
  graph,
  fallback,
  selectedTargets,
}) {
  paths = [...new Set(paths)].sort((a, b) => a.localeCompare(b))
  const unowned = paths.filter((path) => !owner(path, graph.graph.nodes))
  const reason =
    fallback ??
    (!Object.keys(graph.tasks.tasks).length
      ? 'No matching Nx tasks for changed files.'
      : unowned.length
        ? `Paths outside Nx project roots: ${unowned.join(', ')}`
        : undefined)
  const taskTargets = reason ? fullTargets : selectedTargets
  const selected = reason && !fallback ? graphFor([], taskTargets, true) : graph
  const tasks = tasksFrom(selected)
  const taskIds = new Set(tasks.map((task) => task.id))
  for (const task of tasks) {
    task.reason = reason
      ? 'full fallback'
      : paths.some((path) => owner(path, selected.graph.nodes)?.name === task.project)
        ? 'changed project'
        : 'Nx dependency closure'
  }
  const checks = fastChecks(paths, selected.graph.nodes, taskIds, !!reason)
  const services = []
  const bullmq = taskIds.has('@aonida/jobs-bullmq:test')
  // Focused tests run outside the package scripts that set the profile.
  const focused = checks.find(({ args }) => args[1] === 'test')
  const files = focused?.args ?? []
  if (files.some((path) => path.startsWith('packages/aonida/postgres-test/')))
    focused.serviceProfile = 'cache'
  else if (
    files.some(
      (path) =>
        path.startsWith('tests/integration/') ||
        (path.startsWith('packages/providers/jobs/bullmq/') && path.includes('.integration.')),
    )
  )
    focused.serviceProfile = 'redis'
  else if (
    files.some((path) => path.startsWith('tests/migrations/') || path.includes('.integration.'))
  )
    focused.serviceProfile = 'postgres'
  const profile = focused?.serviceProfile
  if (profile || bullmq || taskIds.has('@aonida/modules:test'))
    services.push('disposable PostgreSQL')
  if (bullmq || profile === 'redis' || profile === 'cache') services.push('Redis')
  if (profile === 'cache') services.push('Valkey')
  if (reason)
    checks.unshift({
      args: ['bun', 'run', 'check:tooling'],
      reason: `Full tooling checks because ${reason}`,
    })
  return {
    version: 1,
    status: paths.length || reason ? 'selected' : 'no-changes',
    range: {
      mode: explicit ? 'committed-range' : 'local',
      ...(base ? { base } : {}),
      ...(head ? { head } : {}),
    },
    changedPaths: paths,
    tasks,
    checks,
    services,
    ...(reason ? { fallback: { reason, scope: 'all Nx projects and tooling checks' } } : {}),
    nx: { targets: taskTargets, execution: reason ? 'run-many --all' : 'affected --stdin' },
    _execution: { paths, all: !!reason, targets: taskTargets },
  }
}

function execute(plan) {
  // Service suites import built workspace packages even on a fresh checkout.
  const buildFirst = plan.checks.some((check) => check.serviceProfile)
  if (buildFirst) executeNx(plan)
  for (const check of plan.checks) {
    if (check.serviceProfile) console.info(`Focused service profile: ${check.serviceProfile}`)
    const result = spawnSync(check.args[0], check.args.slice(1), {
      cwd: root,
      env: check.serviceProfile
        ? { ...process.env, AONIDA_TEST_SERVICES: check.serviceProfile }
        : process.env,
      stdio: 'inherit',
    })
    if (result.error) throw result.error
    if (result.status !== 0)
      throw Error(`${check.reason} failed (${result.status ?? result.signal}).`)
  }
  if (!buildFirst) executeNx(plan)
}

function executeNx(plan) {
  const args = nxArgs(plan._execution.targets, plan._execution.all)
  const commandArgs = [resolve(root, 'tooling/maintainers/workspace-build.mjs'), ...args]
  const result = spawnSync(process.execPath, commandArgs, {
    cwd: root,
    env: env(),
    stdio: plan._execution.all ? 'inherit' : ['pipe', 'inherit', 'inherit'],
    input: plan._execution.all ? undefined : `${plan._execution.paths.join('\n')}\n`,
  })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw Error(`Nx task execution failed (${result.status ?? result.signal}).`)
}

export function targetsFor(paths) {
  const targets = new Set()
  for (const path of paths) {
    const area = moduleTestAreas.find((name) => path.startsWith('packages/modules/' + name + '/'))
    if (
      !area ||
      path.includes('.integration.') ||
      !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
      !existsSync(resolve(root, path))
    )
      return fullTargets
    targets.add('test:' + area)
  }
  return [...targets].sort((a, b) => a.localeCompare(b))
}

export function discover(range) {
  const { paths, base, head, explicit } = range
  if (paths.some((path) => /[\r\n]/.test(path)))
    throw Error('Git paths containing line breaks cannot be planned safely.')
  let fallback = range.fallback
  if (!fallback && !paths.length) {
    return {
      version: 1,
      status: 'no-changes',
      range: {
        mode: range.explicit ? 'committed-range' : 'local',
        base: range.base,
        head: range.head,
      },
      changedPaths: [],
      tasks: [],
      checks: [],
      services: [],
      nx: { targets: [], execution: 'none' },
    }
  }
  const selectedTargets = targetsFor(paths)
  let graph
  if (!fallback) {
    try {
      graph = graphFor(paths, selectedTargets)
    } catch (error) {
      fallback = error.message
    }
  }
  if (fallback) graph = graphFor([], fullTargets, true)
  return createPlan({ paths, base, head, explicit, graph, fallback, selectedTargets })
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArguments(argv)
  const plan = discover(resolveChangedPaths(options))
  if (plan.status === 'no-changes') {
    console.log(options.json ? JSON.stringify(plan) : 'check:affected: no changes')
    return
  }
  const { _execution, ...json } = plan
  if (options.json) console.log(JSON.stringify(json))
  else {
    console.log(
      `check:affected: ${plan.range.mode}${plan.fallback ? `; fallback: ${plan.fallback.reason}` : ''}`,
    )
    for (const service of plan.services) console.log('service: ' + service)
    for (const path of plan.changedPaths) console.log(`changed ${path}`)
    for (const task of plan.tasks)
      console.log(
        `${task.id} (${task.reason})${task.prerequisites.length ? ` depends on ${task.prerequisites.join(', ')}` : ''}`,
      )
    for (const check of plan.checks)
      console.log(`${check.reason}: ${check.args.map((value) => JSON.stringify(value)).join(' ')}`)
  }
  if (!options.plan && !options.json) execute(plan)
}

if (import.meta.main) {
  try {
    main()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected planner failure.'
    if (process.argv.includes('--json'))
      console.log(JSON.stringify({ version: 1, status: 'incomplete', failure: message }))
    else console.error(`check:affected: ${message}`)
    process.exitCode = 1
  }
}
