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
        !Number.isSafeInteger(run.databaseId))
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

if (import.meta.main) {
  const [, , branch, sha] = process.argv
  await watchQuality(
    branch,
    sha,
    (event) =>
      JSON.parse(
        execFileSync(
          'gh',
          [
            'run',
            'list',
            '--repo',
            'klnap/tbd-cms',
            '--workflow',
            'quality.yml',
            '--branch',
            branch,
            '--commit',
            sha,
            '--event',
            event,
            '--limit',
            '1',
            '--json',
            'databaseId,workflowName,event,headBranch,headSha,status,conclusion',
          ],
          { encoding: 'utf8', timeout: 30000 },
        ),
      )[0],
    console.log,
    () => delay(intervalMs),
  )
}
