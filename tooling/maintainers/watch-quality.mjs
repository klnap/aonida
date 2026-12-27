import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

// Include runner queue time, the build, the longest downstream job and aggregation.
const intervalMs = 45_000
const maxIntervals = (90 * 60_000) / intervalMs

export async function watchQuality(branch, sha, lookup, report, pause) {
  if (!branch || !/^[a-f0-9]{40}$/.test(sha)) throw Error('Expected branch and full SHA')
  const event = branch === 'main' ? 'push' : 'pull_request'
  let previous
  for (let attempt = 0; attempt <= maxIntervals; attempt++) {
    if (attempt) await pause()
    const run = lookup(event)
    if (
      run &&
      (run.headSha !== sha ||
        run.event !== event ||
        run.headBranch !== branch ||
        run.workflowName !== 'Quality gates' ||
        !Number.isSafeInteger(run.databaseId) ||
        run.databaseId <= 0)
    )
      throw Error('Unexpected CI identity')
    const state = run
      ? [run.databaseId, run.status, run.conclusion].join(' ').trim()
      : 'Awaiting run'
    if (state !== previous) report(state)
    previous = state
    if (run?.status === 'completed') {
      if (run.conclusion !== 'success') throw Error(state)
      return
    }
  }
  throw Error('CI unconfirmed before timeout')
}

// Resolve the workflow by filename in the same request as the filtered run lookup.
export function qualityRun(branch, sha, event, execute = execFileSync) {
  const query = new URLSearchParams({ branch, head_sha: sha, event, per_page: '1' })
  const endpoint = 'repos/klnap/aonida/actions/workflows/quality.yml/runs?' + query
  const { workflow_runs: runs } = JSON.parse(
    execute('gh', ['api', endpoint], { encoding: 'utf8', timeout: 30000 }),
  )
  if (!Array.isArray(runs) || runs.length > 1) throw Error('Unexpected CI response')
  const [run] = runs
  if (!runs.length) return
  if (run?.repository?.id !== 1486042044) throw Error('Unexpected CI repository')
  return {
    databaseId: run.id,
    headSha: run.head_sha,
    headBranch: run.head_branch,
    event: run.event,
    workflowName: run.name,
    status: run.status,
    conclusion: run.conclusion,
  }
}

if (import.meta.main) {
  const [, , branch, sha] = process.argv
  await watchQuality(
    branch,
    sha,
    (event) => qualityRun(branch, sha, event),
    console.log,
    () => delay(intervalMs),
  )
}
