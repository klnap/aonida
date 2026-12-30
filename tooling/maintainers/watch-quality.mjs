import { readFileSync } from 'node:fs'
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
      return run.databaseId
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

// Run from trusted main so a candidate cannot certify its own aggregate check.
export function verifyAudit(workflow) {
  const { jobs, permissions } = JSON.parse(
    execFileSync(
      'bun',
      ['-e', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'],
      { input: workflow, encoding: 'utf8' },
    ),
  )
  const audit = jobs.audit
  const [group, base, candidate] = audit.steps.slice(-3)
  if (
    permissions.contents !== 'read' ||
    Object.keys(permissions).length !== 1 ||
    audit.permissions ||
    audit.if ||
    audit['continue-on-error'] ||
    audit.steps.some((step) => step['continue-on-error']) ||
    group?.if !== "github.event_name == 'merge_group'" ||
    group.env?.BASE_SHA !== '${{ github.event.merge_group.base_sha }}' ||
    group.run !== base.run ||
    base.if !== "github.event_name == 'pull_request'" ||
    base.env?.BASE_SHA !== '${{ github.event.pull_request.base.sha }}' ||
    base.run?.trim() !==
      [
        'set -euo pipefail',
        '[[ "$BASE_SHA" =~ ^[0-9a-f]{40}$ ]]',
        'git show "$BASE_SHA:tooling/maintainers/dependency-policy.ts" > "$RUNNER_TEMP/base-policy.mts"',
        'node "$RUNNER_TEMP/base-policy.mts" release',
      ].join('\n') ||
    candidate.if ||
    candidate.run !== 'node tooling/maintainers/dependency-policy.ts integration'
  )
    throw Error('Unexpected audit commands or permissions')
}

export function verifyJobs(id, sha, event, execute = execFileSync, allowSkip = false) {
  const endpoint = 'repos/klnap/aonida/actions/runs/' + id + '/jobs?per_page=100'
  const { jobs, total_count } = JSON.parse(
    execute('gh', ['api', endpoint], { encoding: 'utf8', timeout: 30000 }),
  )
  if (
    !Array.isArray(jobs) ||
    jobs.length !== total_count ||
    jobs.some((job) => job.run_id !== id || job.head_sha !== sha)
  )
    throw Error('Incomplete or unrelated CI evidence')
  const required = [
    'audit',
    'build',
    'contracts',
    'unit',
    'integration',
    'quality',
    'consumers',
    'browser',
    ...[1, 2, 3, 4].map((n) => 'postgres (' + n + ')'),
  ]
  for (const name of required) {
    const matches = jobs.filter((job) => job.name === name)
    const result = matches[0]?.conclusion
    if (
      matches.length !== 1 ||
      (result !== 'success' && !(allowSkip && name === 'consumers' && result === 'skipped'))
    )
      throw Error('Unconfirmed job: ' + name)
  }
  const audit = jobs.find((job) => job.name === 'audit')
  const steps = ['Audit both locked graphs and enforce the reviewed integration policy']
  if (event === 'pull_request') steps.push('Enforce the trusted base policy on pull requests')
  for (const name of steps)
    if (!audit.steps.some((step) => step.name === name && step.conclusion === 'success'))
      throw Error('Unconfirmed audit step: ' + name)
}

export function verificationBase(branch, sha, git, pulls) {
  const tip = git('rev-parse', 'origin/main').trim()
  if (branch === 'main') return sha + '^1'
  if (git('merge-base', tip, sha).trim() === tip) return tip
  // Auto-merge may have replaced the reviewed head with its squash during the run.
  const parent = git('rev-parse', tip + '^1').trim()
  const merged = pulls(sha).some(pr => pr.merged_at && pr.merge_commit_sha === tip &&
    pr.base.ref === 'main' && pr.base.sha === parent && pr.head.ref === branch && pr.head.sha === sha)
  if (!merged || git('rev-parse', tip + '^{tree}') !== git('rev-parse', sha + '^{tree}'))
    throw Error('Reviewed head does not match the integrated revision')
  return parent
}

if (import.meta.main) {
  const [, , branch, sha] = process.argv
  const id = await watchQuality(
    branch,
    sha,
    (event) => qualityRun(branch, sha, event),
    console.log,
    () => delay(intervalMs),
  )
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
  verifyAudit(git('show', sha + ':.github/workflows/quality.yml'))
  const base = verificationBase(branch, sha, git, head => JSON.parse(execFileSync(
    'gh', ['api', 'repos/klnap/aonida/commits/' + head + '/pulls'], { encoding: 'utf8' },
  )))
  git('merge-base', '--is-ancestor', base, sha)
  const inputs = readFileSync(new URL('../../.github/consumer-inputs', import.meta.url), 'utf8').trim().split('\n')
  if (!inputs[0]) throw Error('Empty consumer scope')
  const affected = git('diff', '--name-only', base, sha, '--', '.github/consumer-inputs') ||
    git('diff', '--no-renames', '--name-only', base, sha, '--', ...inputs)
  verifyJobs(id, sha, branch === 'main' ? 'push' : 'pull_request', execFileSync, !affected)
}
