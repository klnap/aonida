import { statfsSync } from 'node:fs'
import { availableParallelism, loadavg, totalmem } from 'node:os'

// A coarse local signal. The operator also checks actual workload and service budgets.
export function pressure(cwd) {
  const disk = statfsSync(cwd)
  return (
    loadavg()[0] >= availableParallelism() ||
    process.availableMemory() < Math.min(totalmem() / 10, 1024 ** 3) ||
    disk.bavail * disk.bsize < 1024 ** 3
  )
}

const holdsScope = (task) =>
  [
    'implementing',
    'verifying',
    'pr_pending',
    'merge_ready',
    'integrating',
    'main_pending',
    'blocked',
  ].includes(task.status)
const hasPR = (task) => task.pr && !['completed', 'cancelled', 'main_pending'].includes(task.status)
export const integrating = (task) => ['integrating', 'main_pending'].includes(task.status)
const scopes = (task) =>
  [...(task.areas ?? []), ...(task.contracts ?? [])].map((area) =>
    area.trim().toLowerCase().replaceAll('\\', '/').replace(/\/+$/, ''),
  )

function hasOverlap(left, right) {
  const other = scopes(right)
  return scopes(left).some((x) =>
    other.some((y) => x === y || x.startsWith(y + '/') || y.startsWith(x + '/')),
  )
}

// Conservatively budget concurrent compilers. A small host can still verify one task.
export function verificationLimit(
  freeCPUs = availableParallelism() - loadavg()[0],
  freeBytes = process.availableMemory(),
) {
  return Math.max(1, Math.floor(Math.min(freeCPUs / 4, freeBytes / (4 * 1024 ** 3))))
}

// Called under the shared task lock before reserving local resources.
export function admit(note, others, heavy = verificationLimit()) {
  if (others.some((task) => task.invalid))
    throw Error('Reconcile invalid task records before starting work')
  const active = others.filter(holdsScope)
  if (active.some((task) => task.worktree === note.worktree || task.branch === note.branch))
    throw Error('Each active task requires a separate worktree and branch')
  if (
    note.status === 'verifying' &&
    others.filter((task) => task.status === 'verifying').length >= heavy
  )
    throw Error('Another local verification is active')
  if (integrating(note) && others.some(integrating)) throw Error('Another integration is active')
  if (
    ['implementing', 'verifying'].includes(note.status) &&
    active.some((task) => hasOverlap(note, task))
  )
    throw Error('Overlapping active task scope')
}

// Advisory only. Never start a process, change worktrees or infer approval from a roadmap.
export function select(tasks, capacity = null, constrained = false, prCapacity = null) {
  if (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < 0))
    throw Error('Invalid capacity')
  if (prCapacity !== null && (!Number.isSafeInteger(prCapacity) || prCapacity < 0))
    throw Error('Invalid PR capacity')
  const active = tasks.filter((t) => t.status === 'implementing')
  const verifying = tasks.filter((t) => t.status === 'verifying')
  const prs = tasks.filter(hasPR)
  const occupied = tasks.filter(holdsScope)
  const canOpenPR =
    (prCapacity === null || prs.length < prCapacity) && !tasks.some((t) => t.invalid)
  const limit = constrained ? 0 : capacity
  const candidate =
    !tasks.some((t) => t.invalid) &&
    (limit === null || active.length < limit) &&
    tasks.find(
      (t) =>
        ['ready', 'queued'].includes(t.status) &&
        !t.pending.length &&
        !t.conflicts.length &&
        !occupied.some((other) => hasOverlap(t, other)),
    )
  return {
    implementing: active.length,
    verifying: verifying.length,
    verificationLimit: verificationLimit(),
    openPRs: prs.length,
    prLimit: prCapacity,
    canOpenPR,
    integrating: tasks.some(integrating),
    constrained,
    limit,
    next: candidate?.id ?? null,
  }
}
