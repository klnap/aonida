import { mkdir, readFile, rename, rm, lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

type Phase = 'configuration' | 'startup' | 'dashboard' | 'ready'
export type DevelopmentAttempt = {
  phase: Phase
  code?: string
  revision?: number
  activeRevision?: number
  workerPid?: number
}
const filename = join(process.cwd(), '.aonida', 'development.json')

// One latest attempt per project. Never persist messages, environment, stack or source.
export async function recordDevelopment(attempt: DevelopmentAttempt) {
  const temp = filename + '.' + randomUUID()
  try {
    await mkdir(join(process.cwd(), '.aonida'), { recursive: true, mode: 0o700 })
    const previous = await developmentStatus()
    const previousRevision = 'revision' in previous ? previous.revision : undefined
    if (attempt.revision !== undefined && previousRevision !== undefined && attempt.revision < previousRevision) return
    const recovered = previous.status === 'failed' || previous.status === 'starting' && previous.recovering
    await writeFile(temp, JSON.stringify({ ...attempt, pid: Number(process.env.AONIDA_DEV_SUPERVISOR ?? process.pid), time: Date.now(), recovering: recovered }),
      { flag: 'wx', mode: 0o600 })
    await rename(temp, filename)
  } catch {
    await rm(temp, { force: true }).catch(() => undefined)
    // A failed writer never owns the published file. Another worker may already be serving.
  }
}

export async function developmentStatus() {
  const unavailable = { status: 'unavailable', runtime: 'unknown' } as const
  try {
    const info = await lstat(filename)
    if (!info.isFile() || info.size > 1024 || (info.mode & 0o077) !== 0 ||
        (process.getuid && info.uid !== process.getuid())) return unavailable
    const { phase, code, pid, time, recovering, revision, activeRevision, workerPid } = JSON.parse(await readFile(filename, 'utf8'))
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
    return { status, phase, time, recovering: recovering === true, ...(code ? { code } : {}),
      ...(revision === undefined ? {} : { revision }),
      ...(activeRevision === undefined ? {} : { activeRevision, workerPid }),
      runtime: activeRevision !== undefined || status === 'current' || status === 'resolved' ? 'last_started' : 'unknown' }
  } catch { return unavailable }
}
