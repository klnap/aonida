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

// Called under the task directory lock. Review capacity before using the optional third slot.
export function admit(note, others) {
  if (others.some((task) => task.invalid))
    throw Error('Reconcile invalid task records before starting work')
  const active = others.filter(holdsScope)
  if (active.some((task) => task.worktree === note.worktree || task.branch === note.branch))
    throw Error('Each active task requires a separate worktree and branch')
  if (note.status === 'verifying' && others.some((task) => task.status === 'verifying'))
    throw Error('Another local verification is active')
  if (integrating(note) && others.some(integrating)) throw Error('Another integration is active')
  if (
    note.status === 'implementing' &&
    others.filter((task) => task.status === 'implementing').length >= 3
  )
    throw Error('Implementation capacity reached')
  if (note.status === 'implementing' && active.some((task) => hasOverlap(note, task)))
    throw Error('Overlapping active task scope')
  if (hasPR(note) && others.filter(hasPR).length >= 5) throw Error('PR capacity reached')
}

// Advisory only. Never start a process, change worktrees or infer approval from a roadmap.
export function select(tasks, capacity = 2, constrained = false, prCapacity = 3) {
  if (!Number.isSafeInteger(capacity) || capacity < 0) throw Error('Invalid capacity')
  if (!Number.isSafeInteger(prCapacity) || prCapacity < 0 || prCapacity > 5)
    throw Error('Invalid PR capacity')
  const active = tasks.filter((t) => t.status === 'implementing')
  const verifying = tasks.filter((t) => t.status === 'verifying')
  const prs = tasks.filter(hasPR)
  const occupied = tasks.filter(holdsScope)
  const canOpenPR = prs.length < prCapacity && !tasks.some((t) => t.invalid)
  const limit = constrained ? 0 : Math.min(capacity, verifying.length || !canOpenPR ? 2 : 3)
  const candidate =
    !tasks.some((t) => t.invalid) &&
    active.length < limit &&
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
    openPRs: prs.length,
    prLimit: prCapacity,
    canOpenPR,
    integrating: tasks.some(integrating),
    constrained,
    limit,
    next: candidate?.id ?? null,
  }
}
