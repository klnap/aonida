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

// Advisory only. Never start a process, change worktrees or infer approval from a roadmap.
export function select(tasks, capacity = 2, constrained = false) {
  if (!Number.isSafeInteger(capacity) || capacity < 0) throw Error('Invalid capacity')
  const active = tasks.filter((t) => t.status === 'implementing')
  const verifying = tasks.filter((t) => t.status === 'verifying')
  const prs = tasks.filter((t) => t.pr && t.status !== 'main_pending')
  const integrating = tasks.some((t) => t.status === 'main_pending')
  const busy = new Set(
    tasks
      .filter((t) =>
        [
          'implementing',
          'verifying',
          'pr_pending',
          'merge_ready',
          'main_pending',
          'blocked',
        ].includes(t.status),
      )
      .flatMap((t) => t.areas),
  )
  // Remote waits free implementation slots. A full PR backlog discourages further expansion.
  const limit = constrained
    ? 0
    : prs.length >= 3 || verifying.length
      ? Math.min(capacity, 2)
      : capacity
  const candidate =
    active.length < limit &&
    tasks.find(
      (t) =>
        ['ready', 'queued'].includes(t.status) &&
        !t.pending.length &&
        !t.conflicts.length &&
        !t.areas.some((area) => busy.has(area)),
    )
  return {
    implementing: active.length,
    verifying: verifying.length,
    openPRs: prs.length,
    integrating,
    constrained,
    limit,
    next: candidate?.id ?? null,
  }
}
