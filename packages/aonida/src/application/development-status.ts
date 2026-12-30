import { readdir, rmdir, mkdir, readFile, rename, rm, lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { secretFailure } from './auth-secret.js'
import { randomUUID } from 'node:crypto'
import type { DiagnosticCheck } from '../contracts/dashboard/diagnostics.js'

type Phase = 'configuration' | 'startup' | 'dashboard' | 'ready'
export type DevelopmentAttempt = {
  phase: Phase
  code?: string
  revision?: number
  activeRevision?: number
  workerPid?: number
  diagnostic?: DiagnosticCheck
}
function developmentPaths(root = process.cwd()) {
  const directory = join(root, '.aonida')
  const filename = join(directory, 'development.json')
  return { directory, filename, lock: filename + '.lock' }
}

// Publish a nonempty directory atomically. A stale observer may only remove the
// exact marker it saw. rmdir cannot remove a replacement owner's nonempty lock.
async function releaseWriter(lock: string, marker: string) {
  await rm(join(lock, marker), { force: true })
  await rmdir(lock).catch(() => undefined)
}

async function acquireWriteLock(lock: string) {
  const marker = process.pid + '-' + randomUUID()
  const candidate = lock + '.' + marker
  await mkdir(candidate, { mode: 0o700 })
  try {
    await writeFile(join(candidate, marker), '', { flag: 'wx', mode: 0o600 })
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      try {
        await rename(candidate, lock)
        return () => releaseWriter(lock, marker)
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      }
      const [owner] = await readdir(lock).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return []
      })
      if (owner && /^[1-9]\d{0,9}-[a-f0-9-]{36}$/.test(owner)) {
        try { process.kill(Number(owner.split('-')[0]), 0) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') await releaseWriter(lock, owner)
        }
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('Timed out waiting for development status writer')
  } catch (error) {
    await rm(join(candidate, marker), { force: true })
    await rmdir(candidate)
    throw error
  }
}

// One latest attempt per project. Never persist messages, environment, stack or source.
export async function recordDevelopment(attempt: DevelopmentAttempt, root?: string) {
  const { directory, filename, lock } = developmentPaths(root)
  const temp = filename + '.' + randomUUID()
  let release: (() => Promise<void>) | undefined
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    release = await acquireWriteLock(lock)
    const previous = await developmentStatus(root)
    const previousRevision = 'revision' in previous ? previous.revision : undefined
    if (attempt.revision !== undefined && previousRevision !== undefined && attempt.revision < previousRevision) return
    const recovered = previous.status === 'failed' || previous.status === 'starting' && previous.recovering
    const { diagnostic, ...state } = attempt
    await writeFile(temp, JSON.stringify({ ...state, dependencyChain: dependencyPath(state.code, diagnostic?.dependencyChain),
      location: state.code ? sourcePosition(diagnostic?.location) : undefined,
      pid: Number(process.env.AONIDA_DEV_SUPERVISOR ?? process.pid), time: Date.now(), recovering: recovered }),
      { flag: 'wx', mode: 0o600 })
    await rename(temp, filename)
  } catch {
    await rm(temp, { force: true }).catch(() => undefined)
    // A failed writer never owns the published file. Another worker may already be serving.
  } finally {
    await release?.().catch(() => undefined)
  }
}

export async function developmentStatus(root?: string) {
  const { filename } = developmentPaths(root)
  const unavailable = { status: 'unavailable', runtime: 'unknown' } as const
  try {
    const info = await lstat(filename)
    if (!info.isFile() || info.size > 4096 || (info.mode & 0o077) !== 0 ||
        (process.getuid && info.uid !== process.getuid())) return unavailable
    const { phase, code, pid, time, recovering, revision, activeRevision, workerPid, dependencyChain, location } = JSON.parse(await readFile(filename, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(time) || time > Date.now() ||
        !['configuration', 'startup', 'dashboard', 'ready'].includes(phase) ||
        code !== undefined && (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(code))) return unavailable
    if ([revision, activeRevision, workerPid].some(value => value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) ||
        activeRevision !== undefined && (revision === undefined || activeRevision > revision || workerPid === undefined)) return unavailable
    try { process.kill(pid, 0) } catch { return { ...unavailable, status: 'stale', time } as const }
    if (Date.now() - time > 86_400_000) return { ...unavailable, status: 'stale', time } as const
    if (activeRevision !== undefined) {
      try { process.kill(workerPid, 0) }
      catch {
        // Keep the revision fence even when a worker dies before the supervisor notices.
        return { ...unavailable, status: 'stale', time, revision } as const
      }
    }
    const status = code ? 'failed' : phase !== 'ready' ? 'starting' : recovering ? 'resolved' : 'current'
    const failure = startupDiagnostic(code, phase, dependencyChain)
    const position = sourcePosition(location)
    const diagnostic = failure && position ? { ...failure, location: position } : failure
    return { status, phase, time, recovering: recovering === true, ...(code ? { code } : {}), ...(diagnostic ? { diagnostic } : {}),
      ...(revision === undefined ? {} : { revision }),
      ...(activeRevision === undefined ? {} : { activeRevision, workerPid }),
      runtime: activeRevision !== undefined || status === 'current' || status === 'resolved' ? 'last_started' : 'unknown' }
  } catch { return unavailable }
}

function sourcePosition(value: unknown): DiagnosticCheck['location'] {
  if (!value || typeof value !== 'object' || !('file' in value && 'line' in value && 'column' in value)) return
  const { file, line, column } = value
  if (typeof file !== 'string' || file.startsWith('/') || !/^[\w./ -]{1,240}\.[cm]?[jt]sx?$/.test(file) ||
      /(^|\/)(\.\.|node_modules|\.aonida)\//.test(file) ||
      typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 ||
      typeof column !== 'number' || !Number.isSafeInteger(column) || column < 1) return
  return { file, line, column }
}

function dependencyPath(code: string | undefined, value: unknown): string[] | undefined {
  if (code !== 'MISSING_DEPENDENCY' && code !== 'MODULE_CYCLE') return
  if (Array.isArray(value) && value.length >= 2 && value.length <= 16 &&
      value.every(name => typeof name === 'string' && /^(?:content-transfer|[a-z][A-Za-z0-9]{0,63})$/.test(name))) return value
}

// Rebuild display text from bounded identifiers. Never trust persisted exception text.
function startupDiagnostic(code: string | undefined, phase: Phase, path: unknown): DiagnosticCheck | undefined {
  if (!code) return
  if (code === 'DATABASE_MIGRATION_ERROR') return {
    code, phase, severity: 'error', capability: 'schema', status: 'misconfigured',
    message: 'The database schema requires migration review.',
    remediation: 'Run aonida migration:status and review model changes before applying a migration.',
  }
  const secret = secretFailure(code)
  if (secret) return secret
  const dependencyChain = dependencyPath(code, path)
  const cycle = code === 'MODULE_CYCLE'
  return {
    code, phase, severity: 'error', capability: 'application', status: 'misconfigured',
    message: dependencyChain ? (cycle ? 'Circular module dependency.' : 'Required module unavailable.')
      : code === 'SOURCE_SYNTAX_ERROR' ? 'The project source could not be parsed.' : 'Development startup failed.',
    remediation: dependencyChain ? (cycle ? 'Remove a dependency edge from the reported cycle.' : 'Register the required module or correct modules.required.')
      : 'Inspect the failing phase and run aonida doctor --json before retrying.',
    ...(dependencyChain && { owner: dependencyChain[0]!, declarationPath: 'modules.required', dependencyChain }),
  }
}
