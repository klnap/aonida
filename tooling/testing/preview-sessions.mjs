import { randomUUID } from 'node:crypto'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const sessionPrefix = 'session-'
const manifestName = 'owner.json'
const defaultLeaseMs = 10 * 60_000

export function defaultPreviewSessionRoot() {
  return join(tmpdir(), `aonida-preview-sessions-${process.getuid?.() ?? 'local'}`)
}

export async function createPreviewSession({ task, revision, runner = 'host', sessionRoot = defaultPreviewSessionRoot(), leaseMs = defaultLeaseMs, now = Date.now() }) {
  if (!/^[1-9]\d{0,8}$/.test(String(task)) || !/^[a-f0-9]{40}$/.test(revision) || !Number.isSafeInteger(leaseMs) || leaseMs < 1) {
    throw new Error('Invalid preview session identity or lease.')
  }
  const root = resolve(sessionRoot)
  await ensurePrivateDirectory(root)
  const instance = randomUUID()
  const directory = join(root, sessionPrefix + instance)
  await mkdir(directory, { mode: 0o700 })
  const ownerStartToken = await processStartToken(process.pid)
  if (process.platform === 'linux' && !ownerStartToken) {
    await rm(directory, { recursive: true, force: true })
    throw new Error('Cannot record a safe process identity for this preview owner.')
  }
  const record = {
    version: 1,
    instance,
    task: Number(task),
    revision,
    runner,
    host: hostname(),
    owner: { pid: process.pid, startToken: ownerStartToken },
    child: null,
    state: 'starting',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + leaseMs).toISOString(),
    directory,
  }
  await writePreviewSession(record, root)
  return record
}

export async function writePreviewSession(record, sessionRoot = defaultPreviewSessionRoot()) {
  validateSession(record, sessionRoot)
  const root = resolve(sessionRoot)
  await ensurePrivateDirectory(root, false)
  await ensurePrivateDirectory(record.directory, false)
  const path = join(record.directory, manifestName)
  const temporary = join(record.directory, `${manifestName}.${randomUUID()}.tmp`)
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    await file.writeFile(JSON.stringify(record) + '\n')
    await file.sync()
  } finally {
    await file.close()
  }
  await rename(temporary, path)
}

export async function listPreviewSessions({ sessionRoot = defaultPreviewSessionRoot(), now = Date.now(), isAlive = processIsAlive } = {}) {
  const root = resolve(sessionRoot)
  if (!await directoryExists(root)) return []
  await ensurePrivateDirectory(root, false)
  const names = await readdir(root)
  const sessions = []
  for (const name of names) {
    if (!name.startsWith(sessionPrefix)) continue
    const instance = name.slice(sessionPrefix.length)
    try {
      const record = await readPreviewSession(instance, root)
      const ownerAlive = record.host === hostname() && await isAlive(record.owner.pid, record.owner.startToken)
      sessions.push({
        instance: record.instance,
        task: record.task,
        revision: record.revision,
        state: record.host !== hostname() ? 'foreign' : ownerAlive ? (Date.parse(record.expiresAt) <= now ? 'expired' : record.state) : 'recoverable',
        ownerAlive,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      })
    } catch {
      sessions.push({ instance, state: 'invalid' })
    }
  }
  return sessions.sort((left, right) => String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? '')))
}

export async function stopPreviewSession(instance, {
  sessionRoot = defaultPreviewSessionRoot(),
  isAlive = processIsAlive,
  isGroupAlive = processGroupIsAlive,
  signal = (pid, value) => process.kill(pid, value),
  waitMs = 5000,
  intervalMs = 50,
  wait = delay,
  cleanupResources,
} = {}) {
  if (!/^[a-f0-9-]{36}$/.test(instance ?? '')) throw new Error('Provide a preview instance UUID.')
  const root = resolve(sessionRoot)
  let record
  try {
    record = await readPreviewSession(instance, root)
  } catch (error) {
    if (error.code === 'ENOENT') return { instance, state: 'stopped' }
    throw error
  }
  if (record.host !== hostname()) return { instance, state: 'foreign' }
  record.state = 'stopping'
  try {
    await writePreviewSession(record, root)
  } catch (error) {
    if (error.code === 'ENOENT') return { instance, state: 'stopped' }
    throw error
  }
  const ownerAlive = await isAlive(record.owner.pid, record.owner.startToken)
  if (ownerAlive && record.owner.pid !== process.pid) {
    sendSignal(signal, record.owner.pid, 'SIGTERM')
    if (!await waitForExit(record.owner.pid, record.owner.startToken, isAlive, waitMs, intervalMs, wait)) {
      const childAlive = record.child && await isGroupAlive(record.child.pid, record.child.startToken)
      if (childAlive) sendSignal(signal, -record.child.pid, 'SIGTERM')
      if (!await waitForExit(record.owner.pid, record.owner.startToken, isAlive, waitMs, intervalMs, wait)) {
        if (childAlive && await isGroupAlive(record.child.pid, record.child.startToken)) sendSignal(signal, -record.child.pid, 'SIGKILL')
        if (await isAlive(record.owner.pid, record.owner.startToken)) sendSignal(signal, record.owner.pid, 'SIGKILL')
        if (!await waitForExit(record.owner.pid, record.owner.startToken, isAlive, waitMs, intervalMs, wait)) {
          return { instance, state: 'running' }
        }
      }
    }
  }
  if (record.child && await isGroupAlive(record.child.pid, record.child.startToken)) {
    sendSignal(signal, -record.child.pid, 'SIGTERM')
    if (!await waitForExit(record.child.pid, record.child.startToken, isGroupAlive, waitMs, intervalMs, wait)) {
      if (await isGroupAlive(record.child.pid, record.child.startToken)) sendSignal(signal, -record.child.pid, 'SIGKILL')
      if (!await waitForExit(record.child.pid, record.child.startToken, isGroupAlive, waitMs, intervalMs, wait)) {
        return { instance, state: 'running' }
      }
    }
  }
  if (record.runner === 'docker') {
    try {
      const cleanup = cleanupResources ?? (await import('./preview-runner.mjs')).cleanupPreviewDockerResources
      await cleanup(instance)
    }
    catch { return { instance, state: 'running' } }
  }
  await removeOwnedSession(record, root)
  return { instance, state: 'stopped' }
}

export async function recoverPreviewSessions(options = {}) {
  const { sessionRoot = defaultPreviewSessionRoot(), isAlive = processIsAlive } = options
  const sessions = await listPreviewSessions({ sessionRoot, isAlive })
  const recovered = []
  for (const session of sessions) {
    if (session.state !== 'recoverable' && session.state !== 'expired') continue
    const result = await stopPreviewSession(session.instance, options)
    recovered.push(result)
  }
  return recovered
}

export async function readPreviewSession(instance, sessionRoot = defaultPreviewSessionRoot()) {
  if (!/^[a-f0-9-]{36}$/.test(instance ?? '')) throw new Error('Invalid preview instance UUID.')
  const root = resolve(sessionRoot)
  await ensurePrivateDirectory(root, false)
  const directory = join(root, sessionPrefix + instance)
  const directoryStat = await lstat(directory)
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || directoryStat.mode & 0o077 ||
    (process.getuid && directoryStat.uid !== process.getuid())) {
    throw new Error('Preview session directory is not private.')
  }
  const manifestPath = join(directory, manifestName)
  const manifestStat = await lstat(manifestPath)
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.mode & 0o077) {
    throw new Error('Preview session ownership record is not private.')
  }
  const record = JSON.parse(await readFile(manifestPath, 'utf8'))
  validateSession(record, root)
  return record
}

export async function processStartToken(pid) {
  if (process.platform !== 'linux') return undefined
  try {
    const value = await readFile(`/proc/${pid}/stat`, 'utf8')
    const fields = value.slice(value.lastIndexOf(')') + 2).trim().split(/\s+/)
    return fields[19]
  } catch {
    return undefined
  }
}

export async function processIsAlive(pid, startToken) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code !== 'EPERM') throw error
  }
  if (process.platform !== 'linux') return true
  if (typeof startToken !== 'string' || !startToken) return false
  return await processStartToken(pid) === startToken
}

export async function processGroupIsAlive(pid, startToken) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  if (!await processIsAlive(pid, startToken)) return false
  if (process.platform !== 'linux') return true
  try {
    const value = await readFile(`/proc/${pid}/stat`, 'utf8')
    const fields = value.slice(value.lastIndexOf(')') + 2).trim().split(/\s+/)
    return fields[2] === String(pid) && fields[19] === startToken
  } catch {
    return false
  }
}

async function ensurePrivateDirectory(path, create = true) {
  if (create) await mkdir(path, { mode: 0o700, recursive: true })
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink() || info.mode & 0o077 ||
    (process.getuid && info.uid !== process.getuid())) {
    throw new Error('Preview session storage must be a private directory owned by the current user.')
  }
}

async function directoryExists(path) {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink()) throw new Error('Preview session storage cannot be a symbolic link.')
    return info.isDirectory()
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function sendSignal(signal, pid, value) {
  try {
    return signal(pid, value)
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}

function validateSession(record, sessionRoot) {
  const root = resolve(sessionRoot)
  if (!record || record.version !== 1 || !/^[a-f0-9-]{36}$/.test(record.instance ?? '') ||
    !/^[1-9]\d{0,8}$/.test(String(record.task)) || !/^[a-f0-9]{40}$/.test(record.revision ?? '') ||
    !Number.isSafeInteger(record.owner?.pid) || record.owner.pid < 1 ||
    (process.platform === 'linux' && (typeof record.owner.startToken !== 'string' || !record.owner.startToken)) ||
    (record.runner !== undefined && !['host', 'docker'].includes(record.runner)) ||
    typeof record.host !== 'string' || !record.host ||
    !['starting', 'running', 'stopping'].includes(record.state) ||
    record.directory !== join(root, sessionPrefix + record.instance) ||
    Number.isNaN(Date.parse(record.createdAt)) || Number.isNaN(Date.parse(record.expiresAt))) {
    throw new Error('Preview session ownership record is invalid.')
  }
  if (record.child !== null && record.child !== undefined &&
    (!Number.isSafeInteger(record.child.pid) || record.child.pid < 1 ||
      (process.platform === 'linux' && (typeof record.child.startToken !== 'string' || !record.child.startToken)))) {
    throw new Error('Preview child ownership record is invalid.')
  }
}

async function removeOwnedSession(record, root) {
  validateSession(record, root)
  await rm(record.directory, { recursive: true, force: true })
}

async function waitForExit(pid, startToken, isAlive, timeoutMs, intervalMs, wait) {
  const deadline = Date.now() + timeoutMs
  while (await isAlive(pid, startToken)) {
    if (Date.now() >= deadline) return false
    await wait(intervalMs)
  }
  return true
}
