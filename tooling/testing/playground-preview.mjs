import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, open, readFile, realpath, rename, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createPreviewSession,
  defaultPreviewSessionRoot,
  listPreviewSessions,
  recoverPreviewSessions,
  stopPreviewSession,
  writePreviewSession,
  processStartToken,
} from './preview-sessions.mjs'
import { previewDockerAvailable, runIsolatedPreview } from './preview-runner.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fixtureVersion = 2
const browserRequirements = [
  ['AONIDA_DASHBOARD_PLAYWRIGHT_MODULE', constants.R_OK],
  ['AONIDA_DASHBOARD_CHROMIUM', constants.X_OK],
]
const browserOutputLimit = 1024 * 1024

function readGit(...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim()
}

async function registeredCheckout(path) {
  const checkout = await realpath(path)
  const records = readGit('worktree', 'list', '--porcelain', '-z').split('\0\0')
  if (!records.some(record => record.split('\0', 1)[0] === 'worktree ' + checkout)) {
    throw new Error('Choose a registered worktree of the launcher repository.')
  }
  return checkout
}

export function verifyPreviewCheckout(task, revision, git = readGit) {
  if (!/^[1-9]\d{0,8}$/.test(task ?? '') || !/^[a-f0-9]{40}$/.test(revision ?? '')) {
    throw new Error('Provide an issue number and full commit SHA.')
  }
  const taskBranch = new RegExp(`^(feat|fix|refactor|test|docs|ci|chore)/${task}-[^/]+$`)
  if (!taskBranch.test(git('branch', '--show-current')) || git('rev-parse', 'HEAD') !== revision) {
    throw new Error('Run the preview from the matching issue worktree and revision.')
  }
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('The task checkout changed. Choose a committed revision for repeatable evidence.')
  }
}

export function previewCheckoutFingerprint(git = readGit) {
  const head = git('rev-parse', 'HEAD')
  const index = git('ls-files', '--stage', '-z')
  const diff = git('diff', '--binary', 'HEAD')
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)
  const hash = createHash('sha256').update(head).update(index).update(diff)
  for (const path of untracked.sort()) hash.update(JSON.stringify([path, git('hash-object', '--', path)]))
  return { head, fingerprint: hash.digest('hex') }
}

function evidencePath(git, task) {
  const checkout = createHash('sha256').update(git('rev-parse', '--show-toplevel')).digest('hex').slice(0, 16)
  const path = git('rev-parse', '--git-path', 'aonida-preview/issue-343-task-' + task + '-' + checkout + '.json')
  return isAbsolute(path) ? resolve(path) : resolve(git('rev-parse', '--show-toplevel'), path)
}

export async function writePreviewEvidence(taskRoot, evidence) {
  const git = (...args) => execFileSync('git', ['-C', taskRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim()
  const path = evidencePath(git, evidence.task)
  const directory = join(path, '..')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const directoryStat = await lstat(directory)
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || directoryStat.mode & 0o077) throw new Error('Preview evidence directory is not private.')
  const temporary = path + '.' + randomUUID() + '.tmp'
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    await file.writeFile(JSON.stringify(evidence) + '\n')
    await file.sync()
  } finally { await file.close() }
  await rename(temporary, path)
}

export async function previewEvidenceStatus(taskRoot, task) {
  if (!/^[1-9]\d{0,8}$/.test(String(task))) throw new Error('Provide an issue number.')
  const git = (...args) => execFileSync('git', ['-C', taskRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim()
  const path = evidencePath(git, task)
  let evidence
  try {
    const metadata = await lstat(path)
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.mode & 0o077) throw new Error('Preview evidence file is not private.')
    evidence = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return { task: Number(task), status: 'missing' }
    throw error
  }
  if (evidence.version !== 1 || evidence.attachedTo !== 343 || evidence.task !== Number(task) || !/^[a-f0-9]{40}$/.test(evidence.revision ?? '') ||
      !/^[a-f0-9]{64}$/.test(evidence.fingerprint ?? '')) throw new Error('Invalid local preview evidence.')
  const current = previewCheckoutFingerprint(git)
  const stale = current.head !== evidence.revision || current.fingerprint !== evidence.fingerprint
  return { ...evidence, status: stale ? 'stale' : evidence.status, stale }
}

export function previewExecutionMode(options) {
  return parsePreviewOptions(options).execution
}

export function samePreviewCheckout(left, right) {
  return resolve(left) === resolve(right)
}

export function validatePreviewBrowserEvidence(output, expected) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > browserOutputLimit) return undefined
  const candidates = []
  for (const line of output.split(/\r?\n/)) {
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object' && 'browser' in value) candidates.push(value)
    } catch { /* Build and server output are not evidence records. */ }
  }
  if (candidates.length !== 1) return undefined
  const evidence = candidates[0]
  const keys = Object.keys(evidence).sort().join(',')
  if (keys !== 'actions,browser,fixtureVersion,instance,revision,scenario,seedDigest,task' ||
    evidence.browser !== 'passed' || evidence.task !== expected.task || evidence.revision !== expected.revision ||
    evidence.fixtureVersion !== expected.fixtureVersion || evidence.scenario !== expected.scenario ||
    evidence.instance !== expected.instance ||
    typeof evidence.seedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(evidence.seedDigest) ||
    Object.keys(evidence.actions ?? {}).sort().join(',') !== 'readerApprove,reviewerApprove' ||
    evidence.actions.readerApprove !== 'denied' || evidence.actions.reviewerApprove !== 'committed') return undefined
  return { task: evidence.task, revision: evidence.revision, fixtureVersion: evidence.fixtureVersion,
    scenario: evidence.scenario, instance: evidence.instance, seedDigest: evidence.seedDigest, actions: evidence.actions }
}

export function previewReadyOrigin(output, instance) {
  for (const line of output.split('\n')) {
    if (!line.includes('"previewReady"')) continue
    try {
      const record = JSON.parse(line)
      if (record.previewReady !== instance || typeof record.port !== 'number' ||
          !Number.isInteger(record.port) || record.port < 1 || record.port > 65535) continue
      return 'http://127.0.0.1:' + record.port
    } catch { /* Ignore incomplete output and diagnostics. */ }
  }
}

export function previewPassed(status, evidence, { failed = false, cleanupState = 'stopped' } = {}) {
  return status === 0 && Boolean(evidence) && !failed && cleanupState === 'stopped'
}

export function parsePreviewOptions(options) {
  const parsed = { execution: 'isolated-runner', planned: false, checkout: undefined, scenario: 'editorial' }
  let scenarioSeen = false
  let modeSeen = false
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index]
    if (option === '--plan' && !parsed.planned) parsed.planned = true
    else if (option === '--scenario' && !scenarioSeen && options[index + 1] === 'editorial') {
      scenarioSeen = true
      parsed.scenario = options[++index]
    }
    else if ((option === '--trusted-host' || option === '--runner') && !modeSeen) {
      parsed.execution = option === '--trusted-host' ? 'trusted-host' : 'isolated-runner'
      modeSeen = true
    }
    else if (option === '--checkout' && parsed.checkout === undefined && options[index + 1] && !options[index + 1].startsWith('--')) {
      parsed.checkout = resolve(options[++index])
    }
    else throw new Error('Usage: node tooling/testing/playground-preview.mjs <issue> <full SHA> [--scenario editorial] [--plan] [--trusted-host|--runner] [--checkout PATH], status, stop <instance>, or recover')
  }
  return parsed
}

export async function browserInputs(environment) {
  const found = {}
  const missing = []
  for (const [key, mode] of browserRequirements) {
    const path = environment[key]
    const available = path && isAbsolute(path) && await stat(path).then(async entry => {
      if (!entry.isFile()) return false
      await access(path, mode)
      return true
    }).catch(() => false)
    if (!available) missing.push(key)
    else found[key] = path
  }
  return { found, missing }
}

export async function runPreview([task, revision, ...options], { sessionRoot = defaultPreviewSessionRoot() } = {}) {
  if (task === 'status') {
    if (revision === undefined && options.length === 0) {
      console.log(JSON.stringify({ sessions: await listPreviewSessions({ sessionRoot }) }))
      return 0
    }
    const [checkoutOption, checkoutPath, ...extra] = options
    if (!revision || checkoutOption !== '--checkout' || !checkoutPath || extra.length) throw new Error('Usage: node tooling/testing/playground-preview.mjs status [issue --checkout PATH]')
    const taskRoot = await registeredCheckout(checkoutPath)
    console.log(JSON.stringify({ evidence: await previewEvidenceStatus(taskRoot, revision) }))
    return 0
  }
  if (task === 'stop') {
    if (!revision || options.length) throw new Error('Usage: node tooling/testing/playground-preview.mjs stop <instance>')
    const result = await stopPreviewSession(revision, { sessionRoot })
    console.log(JSON.stringify(result))
    return result.state === 'stopped' ? 0 : 1
  }
  if (task === 'recover') {
    if (revision !== undefined || options.length) throw new Error('Usage: node tooling/testing/playground-preview.mjs recover')
    const recovered = await recoverPreviewSessions({ sessionRoot })
    console.log(JSON.stringify({ recovered }))
    return 0
  }
  const { execution, planned, checkout, scenario } = parsePreviewOptions(options)
  const launcherRoot = await realpath(root)
  const taskRoot = checkout ? await realpath(checkout) : launcherRoot
  if (execution === 'trusted-host' && !samePreviewCheckout(taskRoot, launcherRoot)) {
    throw new Error('Trusted-host execution must use the launcher checkout. Omit --checkout or use the isolated runner.')
  }
  if (execution === 'isolated-runner' && samePreviewCheckout(taskRoot, launcherRoot)) {
    const reason = 'Run the launcher from a trusted checkout and pass the task checkout with --checkout PATH.'
    if (planned) {
      console.log(JSON.stringify({ task: Number(task), revision, fixtureVersion, scenario, execution,
        status: 'planned', browser: 'unavailable', missing: [reason] }))
      return 0
    }
    throw new Error(reason)
  }
  await registeredCheckout(taskRoot)
  const gitAtTask = (...args) => execFileSync('git', ['-C', taskRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim()
  verifyPreviewCheckout(task, revision, gitAtTask)
  const checkoutEvidence = previewCheckoutFingerprint(gitAtTask)
  const { found, missing } = await browserInputs(process.env)
  const input = { task: Number(task), revision, fixtureVersion, scenario }
  const runnerAvailable = execution !== 'isolated-runner' || previewDockerAvailable()
  if (execution === 'isolated-runner' && !runnerAvailable) missing.push('local Docker and cached preview runner/PostgreSQL images')
  if (planned || missing.length) {
    console.log(JSON.stringify({ ...input, execution, status: planned ? 'planned' : 'incomplete', browser: missing.some(item => item.startsWith('AONIDA_DASHBOARD_')) ? 'unavailable' : 'available', missing }))
    return planned ? 0 : 1
  }
  const session = await createPreviewSession({ task, revision, runner: execution === 'isolated-runner' ? 'docker' : 'host', sessionRoot, leaseMs: 600_000 })
  const startedAt = performance.now()
  let startupMs
  let loopbackOrigin
  let serviceCleanupMs
  let status
  let failure
  const output = createBoundedCapture(browserOutputLimit)
  const onChildOutput = (chunk, stream) => {
    output.append(chunk)
    if (stream !== 'stdout' || loopbackOrigin || output.overflow) return
    loopbackOrigin = previewReadyOrigin(output.text(), session.instance)
    if (loopbackOrigin) startupMs = Math.round(performance.now() - startedAt)
  }
  try {
    let childExitedAt
    const onChildStart = async ({ pid, startToken: childStartToken }) => {
      session.state = 'running'
      const startToken = childStartToken ?? await processStartToken(pid)
      if (process.platform === 'linux' && !startToken) throw new Error('Cannot record a safe process identity for the preview child.')
      session.child = { pid, startToken }
      await writePreviewSession(session, sessionRoot)
    }
    if (execution === 'isolated-runner') {
      status = await runIsolatedPreview({ session, root: taskRoot, trustedRoot: launcherRoot, dependencyRoot: taskRoot, browser: found, input, onChildStart,
        onChildOutput })
      childExitedAt = performance.now()
      session.child = null
      session.state = 'stopping'
      await writePreviewSession(session, sessionRoot)
    } else {
      const { runServices } = await import('./run-services.mjs')
      const fixture = join(root, 'apps/playground/scripts/task-preview.ts')
      status = await runServices(['postgres', 'bun', 'run', '--no-env-file', fixture], {
        environment: { ...found, PATH: process.env.PATH, TMPDIR: session.directory,
          AONIDA_PLAYGROUND_PREVIEW: JSON.stringify({ ...input, instance: session.instance }), CI: '1' },
        timeoutMs: 600_000,
        onChildStart,
        onChildOutput,
        onChildExit: async () => {
          childExitedAt = performance.now()
          session.child = null
          session.state = 'stopping'
          await writePreviewSession(session, sessionRoot)
        },
      })
    }
    serviceCleanupMs = childExitedAt === undefined ? undefined : Math.round(performance.now() - childExitedAt)
    verifyPreviewCheckout(task, revision, gitAtTask)
  } catch (error) {
    failure = error
  }
  const evidence = output.overflow ? undefined : validatePreviewBrowserEvidence(output.text(), { ...input, instance: session.instance })
  const missingSteps = []
  if (status !== 0) missingSteps.push(status === 124 ? 'runner lease expired' : 'runner exited unsuccessfully')
  if (output.overflow) missingSteps.push('sandbox output exceeded the capture limit')
  if (!evidence) missingSteps.push('browser evidence did not match the requested task, revision, scenario and instance')
  if (failure) missingSteps.push('runner execution or final checkout verification failed')
  const cleanupStartedAt = performance.now()
  const cleanup = await stopPreviewSession(session.instance, { sessionRoot })
  const cleanupMs = Math.round(performance.now() - cleanupStartedAt)
  if (cleanup.state !== 'stopped') missingSteps.push('owned resource cleanup remains pending')
  const browserPassed = previewPassed(status, evidence, { failed: Boolean(failure), cleanupState: cleanup.state })
  const result = { version: 1, attachedTo: 343, ...input, fingerprint: checkoutEvidence.fingerprint, execution, instance: session.instance,
    status: cleanup.state === 'stopped' ? browserPassed ? 'browser-passed' : status === 124 ? 'expired' : 'failed' : 'cleanup-pending',
    browserEvidence: browserPassed ? { actions: evidence.actions, seedDigest: evidence.seedDigest } : 'not-accepted',
    missingSteps, loopbackOrigin, startupMs: startupMs ?? null, serviceCleanupMs: serviceCleanupMs ?? null, cleanupMs,
    residualResources: cleanup.state !== 'stopped' }
  if (checkoutEvidence.head === revision) await writePreviewEvidence(taskRoot, result)
  console.log(JSON.stringify(result))
  if (failure) {
    console.error('Preview failed; raw runner output and paths were suppressed.')
    return 1
  }
  return cleanup.state === 'stopped' && browserPassed ? 0 : cleanup.state === 'stopped' && status === 124 ? 124 : 1
}

function createBoundedCapture(limit) {
  const chunks = []
  let bytes = 0
  let overflow = false
  return {
    append: chunk => {
      if (overflow) return
      const value = Buffer.from(chunk)
      if (bytes + value.byteLength > limit) {
        overflow = true
        return
      }
      chunks.push(value)
      bytes += value.byteLength
    },
    get overflow() { return overflow },
    text() { return Buffer.concat(chunks).toString('utf8') },
  }
}

if (import.meta.main) {
  try { process.exitCode = await runPreview(process.argv.slice(2)) }
  catch (error) {
    console.error(publicCommandError(error))
    process.exitCode = 1
  }
}

function publicCommandError(error) {
  const message = error instanceof Error ? error.message : ''
  if (/^(?:Usage:|Provide an issue number and full commit SHA\.|Run the preview from the matching issue worktree and revision\.|The task checkout changed\.|Trusted-host execution must use the launcher checkout\.|Run the launcher from a trusted checkout and pass the task checkout with --checkout PATH\.)/.test(message)) return message
  return 'Preview command failed; detailed diagnostics were suppressed.'
}
