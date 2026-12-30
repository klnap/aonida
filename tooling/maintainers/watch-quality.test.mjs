import { readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'
import { qualityRun, watchQuality, verificationBase, verifyAudit, verifyJobs } from './watch-quality.mjs'

const sha = 'a'.repeat(40)
test('only the exact reviewed squash can use the previous main tip for package scope', () => {
  const branch = 'test/123-example'
  const pr = { merged_at: '2026-01-01', merge_commit_sha: 'tip',
    base: { ref: 'main', sha: 'parent' }, head: { ref: branch, sha } }
  const git = (command, ref) => {
    if (command === 'merge-base') return 'parent'
    if (ref === 'origin/main') return 'tip'
    if (ref === 'tip^1') return 'parent'
    return 'same-tree'
  }
  expect(verificationBase(branch, sha, git, () => [pr])).toBe('parent')
  for (const change of [{ merged_at: null }, { merge_commit_sha: 'older' },
    { head: { ref: branch, sha: 'other' } }, { base: { ref: 'main', sha: 'older' } }]) {
    expect(() => verificationBase(branch, sha, git, () => [{ ...pr, ...change }])).toThrow()
  }
  expect(() => verificationBase(branch, sha, (command, ref) =>
    ref === 'tip^{tree}' ? 'changed' : git(command, ref), () => [pr])).toThrow()
})
const run = {
  headSha: sha,
  headBranch: 'main',
  event: 'push',
  workflowName: 'Quality gates',
  databaseId: 7,
  status: 'completed',
  conclusion: 'success',
}
const noop = () => {}

test('reports transitions once and waits for exact success', async () => {
  const running = { ...run, status: 'queued', conclusion: '' }
  const queue = [undefined, running, running, run]
  const seen = []
  await watchQuality(
    'main',
    sha,
    () => queue.shift(),
    (state) => seen.push(state),
    noop,
  )
  expect(seen).toEqual(['Awaiting run', '7 queued', '7 completed success'])
})

test('fails closed on absent, failed, unrelated or unavailable checks', async () => {
  for (const result of [
    undefined,
    { ...run, conclusion: 'failure' },
    { ...run, headSha: 'b'.repeat(40) },
    { ...run, event: 'pull_request' },
  ])
    await expect(watchQuality('main', sha, () => result, noop, noop)).rejects.toThrow()
  await expect(
    watchQuality(
      'feat/test',
      sha,
      (event) => ({ ...run, event, headBranch: 'feat/test' }),
      noop,
      noop,
    ),
  ).resolves.toBe(run.databaseId)
  await expect(
    watchQuality(
      'main',
      sha,
      () => {
        throw Error('offline')
      },
      noop,
      noop,
    ),
  ).rejects.toThrow('offline')
})

test('keeps watching a long matrix without repeating unchanged status or waiting forever', async () => {
  const running = { ...run, status: 'in_progress', conclusion: '' }
  const seen = []
  let probes = 0
  await watchQuality(
    'main',
    sha,
    () => (++probes === 80 ? run : running),
    (state) => seen.push(state),
    noop,
  )
  expect(seen).toEqual(['7 in_progress', '7 completed success'])
  let waits = 0
  await expect(
    watchQuality(
      'main',
      sha,
      () => running,
      noop,
      () => waits++,
    ),
  ).rejects.toThrow('timeout')
  expect(waits).toBe(120)
})

test('uses one workflow lookup per poll and rejects unrelated repository responses', () => {
  const branch = 'feat/one&two'
  let requests = 0
  const lookup = (id) =>
    qualityRun(branch, sha, 'pull_request', (program, [action, endpoint]) => {
      requests++
      expect([program, action]).toEqual(['gh', 'api'])
      const [path, query] = endpoint.split('?')
      expect(path).toBe('repos/klnap/aonida/actions/workflows/quality.yml/runs')
      expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
        branch,
        event: 'pull_request',
        head_sha: sha,
        per_page: '1',
      })
      return JSON.stringify({
        workflow_runs: [
          {
            repository: { id },
            id: 7,
            name: run.workflowName,
            head_sha: sha,
            head_branch: branch,
            event: 'pull_request',
            status: 'completed',
            conclusion: 'success',
          },
        ],
      })
    })
  expect(lookup(1486042044)).toEqual({ ...run, headBranch: branch, event: 'pull_request' })
  expect(requests).toBe(1)
  expect(() => lookup(123)).toThrow('repository')
  expect(qualityRun(branch, sha, 'pull_request', () => '{"workflow_runs":[]}')).toBeUndefined()
  expect(() => qualityRun(branch, sha, 'pull_request', () => '{}')).toThrow('response')
})

test('trusted verification rejects a green aggregate with missing or substituted checks', () => {
  const jobs = [
    'audit',
    'build',
    'contracts',
    'unit',
    'integration',
    'quality',
    'consumers',
    'browser',
    'postgres (1)',
    'postgres (2)',
    'postgres (3)',
    'postgres (4)',
  ].map((name) => ({
    name,
    run_id: 7,
    head_sha: sha,
    conclusion: 'success',
    steps: [
      'Audit both locked graphs and enforce the reviewed integration policy',
      'Enforce the trusted base policy on pull requests',
    ].map((name) => ({ name, conclusion: 'success' })),
  }))
  const check = () =>
    verifyJobs(7, sha, 'pull_request', () => JSON.stringify({ jobs, total_count: jobs.length }))
  check()
  jobs[0].steps[1].conclusion = 'skipped'
  expect(check).toThrow(/audit step/)
  jobs[0].steps[1].conclusion = 'success'
  jobs[1].head_sha = 'b'.repeat(40)
  expect(check).toThrow(/unrelated/)
  jobs[1].head_sha = sha
  jobs[6].conclusion = 'skipped'
  expect(check).toThrow(/consumers/)
  jobs[6].conclusion = 'success'
  jobs[7].conclusion = 'skipped'
  expect(check).toThrow(/browser/)
  jobs[7].conclusion = 'success'
  jobs.pop()
  expect(check).toThrow(/postgres/)
})

test('successful labels cannot replace the trusted audit commands', () => {
  const workflow = readFileSync('.github/workflows/quality.yml', 'utf8')
  verifyAudit(workflow)
  for (const command of [
    'node "$RUNNER_TEMP/base-policy.mts" release',
    'node tooling/maintainers/dependency-policy.ts integration',
  ])
    expect(() => verifyAudit(workflow.replace(command, 'echo success'))).toThrow(/audit commands/)
})
