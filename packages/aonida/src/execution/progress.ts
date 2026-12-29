import type { DatabaseAdapter } from '../database/types.js'
import type { DiagnosticCheck } from '../contracts/dashboard/diagnostics.js'

interface Progress {
  oldestDueSeconds: number | null
  overdueCount: number
  capped: boolean
}

function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid progress count.')
  return value
}

function describe(progress: Progress) {
  const { oldestDueSeconds, overdueCount, capped } = progress
  if (typeof capped !== 'boolean' || count(overdueCount) > 1000 || (capped && overdueCount !== 1000) ||
      (oldestDueSeconds === null && overdueCount)) throw new Error('Invalid progress evidence.')
  return oldestDueSeconds === null ? 'No due work.' :
    `Oldest wait: ${count(oldestDueSeconds)} s. Overdue: ${capped ? 'at least ' : ''}${overdueCount}.`
}

export async function progressChecks(
  database: DatabaseAdapter, names: readonly string[] | undefined, threshold: number,
  bounded: <T>(work: Promise<T>) => Promise<T>,
  check: (capability: string, status: DiagnosticCheck['status'], message: string, remediation?: string, code?: string) => DiagnosticCheck,
) {
  const checks: DiagnosticCheck[] = []
  const jobs = database.jobs
  if (jobs) {
    if (!jobs.queueProgress || !names?.length) checks.push(check('jobs.progress', 'unknown', 'No registered job scope or progress probe is available.'))
    else try {
      const result = await bounded(jobs.queueProgress(names, threshold))
      const success = result.lastSuccess === null ? 'none retained' : new Date(result.lastSuccess).toISOString()
      const late = result.overdueCount > 0
      checks.push(check('jobs.progress', late ? 'degraded' : 'healthy',
        `Registered tasks: ${names.length}. ${describe(result)} Last success: ${success}.`,
        late ? 'Inspect pending attempts and verify worker capacity or bounded invocation frequency.' : undefined,
        late ? 'JOBS_OVERDUE' : 'JOBS_ON_TIME'))
    } catch { checks.push(check('jobs.progress', 'unavailable', 'Job progress could not be measured.', 'Check the Jobs schema and database latency.')) }
  }
  const schedules = database.publicationSchedules
  if (schedules && !schedules.progress) checks.push(check('publication.progress', 'unknown', 'Publication timing is not available from this adapter.'))
  if (schedules?.progress) {
    try {
      const result = await bounded(schedules.progress(threshold))
      const late = result.overdueCount > 0
      const failed = count(result.failed) + count(result.conflicts) > 0
      checks.push(check('publication.progress', late || failed ? 'degraded' : 'healthy',
        `${describe(result)} Failed: ${result.failed}. Conflicts: ${result.conflicts}.`,
        late || failed ? 'Inspect schedule phases, current versions and worker progress before retrying.' : undefined,
        late ? 'PUBLICATION_OVERDUE' : failed ? 'PUBLICATION_NEEDS_ATTENTION' : 'PUBLICATION_ON_TIME'))
    } catch { checks.push(check('publication.progress', 'unavailable', 'Publication progress could not be measured.', 'Check the schedule schema and database latency.')) }
  }
  return checks
}
