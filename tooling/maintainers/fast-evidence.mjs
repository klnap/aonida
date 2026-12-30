import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const digest = (value) => createHash('sha256').update(value).digest('hex')

function snapshot(paths) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const head = git('rev-parse', 'HEAD').trim()
  const index = git('ls-files', '--stage', '-z')
  const changed = git('diff', '--name-only', '--no-renames', '-z', 'HEAD')
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
  const generated = git(
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '-z',
    '--',
    ':(glob)packages/*/dist/**',
    ':(glob)packages/providers/*/*/dist/**',
    ':(glob)apps/playground/modules/*/dist/**',
  )
  const inputs = new Set([
    ...paths,
    ...changed.split('\0'),
    ...untracked.split('\0'),
    ...generated.split('\0'),
  ])
  const bun = spawnSync('bun', ['--version'], { encoding: 'utf8', timeout: 2000 }).stdout?.trim()
  const hash = createHash('sha256')
    .update(index)
    .update(process.version)
    .update(bun ?? 'missing')
  for (const path of [...inputs].filter(Boolean).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) {
    const file = resolve(root, path)
    for (let parent = dirname(file); parent !== root; parent = dirname(parent)) {
      if (
        parent === dirname(parent) ||
        lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()
      )
        throw new Error('Unsupported evidence input')
    }
    const stat = lstatSync(file, { throwIfNoEntry: false })
    const value = stat?.isFile()
      ? digest(readFileSync(file))
      : stat?.isSymbolicLink()
        ? digest(readlinkSync(file))
        : null
    hash.update(JSON.stringify([path, stat?.mode, value]))
  }
  return { checkout: digest(root), head, fingerprint: hash.digest('hex') }
}

export function spawnCheck({ args, serviceProfile, input }, options = {}) {
  return spawnSync(args[0], args.slice(1), {
    cwd: root,
    stdio: 'inherit',
    ...options,
    ...(input !== undefined ? { input, stdio: ['pipe', options.stdio?.[1] ?? 'inherit', options.stdio?.[2] ?? 'inherit'] } : {}),
    env: { ...process.env, AONIDA_TEST_SERVICES: serviceProfile ?? '', NX_TUI: 'false' },
  })
}

function describe({ args, reason, serviceProfile }) {
  const id =
    args[0] === 'bun'
      ? args[2] === '--filter' ? args[4] : args[2]
      : args[0] === 'node'
        ? args[1].includes('architecture')
          ? 'architecture'
          : 'types'
        : args[1] === 'run' && args[2]?.endsWith(':lint') ? 'lint' : args[1]
  return {
    id,
    reason,
    owner: 'maintainer',
    requires: serviceProfile ? ['workspace', 'docker'] : ['workspace'],
    ...(serviceProfile ? { serviceProfile } : {}),
    status: 'selected',
  }
}

function failureDetail(result, id) {
  const output = (result.stdout ?? '') + '\n' + (result.stderr ?? '')
  if (/Cannot find (?:package|module)|ERR_MODULE_NOT_FOUND/.test(output))
    return 'missing-dependency'
  if (/timed out|TimeoutError/i.test(output)) return 'timeout'
  if (/AssertionError|expected .* to (?:be|equal)/.test(output)) return 'assertion-failed'
  if (/dependency violations? \([1-9]/.test(output)) return 'dependency-violation'
  if (id === 'types' && /error TS[0-9]+/.test(output)) return 'type-error'
  if (id === 'check:agents') return 'invalid-guidance'
  if (id === 'lint') return 'lint-failed'
  return 'nonzero-exit'
}

// Only compare local evidence. Never skip checks or import statuses into a new run.
export function checkpointName(report, checks) {
  const { version, source, base, checkout, head, fingerprint } = report
  const selection = checks.map(({ args, serviceProfile }) =>
    serviceProfile ? [serviceProfile, ...args] : args,
  )
  return 'check:fast/' + digest(JSON.stringify([version, source, base, checkout, head, fingerprint, selection]))
}

export function compareCheckpoint(name, head, input) {
  const previous = input?.verification ?? input
  if (
    typeof previous?.name !== 'string' ||
    !/^check:fast\/[a-f0-9]{64}$/.test(previous.name) ||
    typeof previous.head !== 'string' ||
    !/^[a-f0-9]{40}$/.test(previous.head) ||
    !Number.isSafeInteger(previous.at) ||
    previous.at < 0 ||
    !['passed', 'failed', 'blocked'].includes(previous.result)
  )
    throw Error('Invalid focused verification record')
  return previous.name === name && previous.head === head ? previous.result : 'stale'
}

export function evidence({ paths, base, explicit, planOnly, checks, previous }) {
  const initial = snapshot(paths)
  const records = checks.map(describe)
  const unverified = ['transitive-effects', 'hosted-pr', 'integrated-main']
  const tests = checks.filter((_, index) => records[index].id === 'test').flatMap(({ args }) => args)
  if (paths.length && !tests.length) unverified.push('affected-tests')
  if (
    paths.some(
      (path) =>
        /\.[cm]?[jt]sx?$/.test(path) &&
        !tests.some(
          (arg) =>
            arg === path ||
            arg.startsWith(path.replace(/\.[^.]+$/, '.') + 'test.') ||
            arg.startsWith(path.replace(/\.[^.]+$/, '.') + 'spec.'),
        ),
    )
  )
    unverified.push('unmatched-source-tests')
  const report = {
    version: 1,
    mode: planOnly ? 'plan' : 'execution',
    source: explicit ? 'explicit' : 'git',
    base: base.trim() || null,
    ...initial,
    changed: paths.length,
    status: !paths.length ? 'no-changes' : !checks.length ? 'unclassified' : 'selected',
    checks: records,
    unverified,
    ...(checks.deferred?.length ? { deferred: checks.deferred } : {}),
  }
  const name = checkpointName(report, checks)
  if (previous !== undefined) report.previous = compareCheckpoint(name, report.head, previous)
  if (planOnly || !checks.length) return report
  report.status = 'passed'
  for (const [index, check] of checks.entries()) {
    const record = records[index]
    if (report.status !== 'passed') {
      record.status = 'skipped'
      continue
    }
    const start = performance.now()
    const result = spawnCheck(check, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    })
    record.durationMs = Math.round(performance.now() - start)
    record.exitCode = result.status
    const missing =
      record.requires.includes('docker') &&
      [result.stdout, result.stderr].some((text) =>
        text?.includes('Service tests require local Docker'),
      )
    record.status =
      result.error?.code === 'ENOENT'
        ? 'unavailable'
        : result.signal || result.error
          ? 'incomplete'
          : result.status === 0
            ? 'passed'
            : missing
              ? 'unavailable'
              : 'failed'
    if (record.status !== 'passed') {
      record.failure = missing
        ? 'missing-docker'
        : result.signal
          ? 'interrupted'
          : result.error
            ? 'execution-error'
            : failureDetail(result, record.id)
      report.status = record.status
    }
  }
  const after = snapshot(paths)
  if (initial.head !== after.head || initial.fingerprint !== after.fingerprint)
    report.status = 'stale'
  report.verification = {
    name,
    head: report.head,
    result: report.status === 'passed' ? 'passed' : report.status === 'failed' ? 'failed' : 'blocked',
    at: Date.now(),
  }
  return report
}
