import { expect, test } from 'vite-plus/test'
import { checkStart, lifecycleUpdate, reviewedScope, verifiedIntegration } from './github-work.mjs'

const task = {
  number: 42,
  planningId: 'DX-02',
  trusted: true,
  status: 'Ready',
  closed: false,
  claimed: false,
  dependenciesReady: true,
  priority: 'High',
  prs: [],
}
const local = { tasks: [], worktrees: [], selection: { constrained: false }, locks: [] }
test('a remote branch, local checkpoint or active work prevents a new start', () => {
  const branch = 'feat/example'
  expect(checkStart(task, local, branch, false)).toBe('example')
  expect(() => checkStart(task, local, branch, true)).toThrow()
  expect(() => checkStart(task, { ...local, tasks: [{ issue: 42 }] }, branch, false)).toThrow()
  expect(() => checkStart(task, local, 'feat/../bad', false)).toThrow()
  for (const patch of [
    { claimed: true },
    { trusted: false },
    { dependenciesReady: false },
    { prs: [{ state: 'OPEN' }] },
  ])
    expect(() => checkStart({ ...task, ...patch }, local, branch, false)).toThrow()
})

test('incomplete integration stays reserved and only a concrete blocker requests Blocked', () => {
  const active = { ...task, claimed: true, status: 'In Progress' }
  const review = { ...active, prs: [{ state: 'OPEN', draft: false, base: 'main' }] }
  expect(lifecycleUpdate({ ...review, ci: 'failure' }, 'sync')).toBe('In Review')
  expect(lifecycleUpdate(active, 'block')).toBe('Blocked')
  expect(lifecycleUpdate({ ...active, status: 'Blocked' }, 'sync')).toBe('Blocked')
  expect(lifecycleUpdate({ ...active, status: 'Blocked' }, 'unblock')).toBe('In Progress')
  expect(() => lifecycleUpdate(review, 'release')).toThrow()
  expect(() => lifecycleUpdate(active, 'finish')).toThrow()
  expect(lifecycleUpdate({ ...active, closed: true, completed: true }, 'finish')).toBe('Done')
})

test('starts require owned paths and explicit contract review', () => {
  const scope = { areas: ['packages/aonida/src'], contracts: ['Config'] }
  expect(reviewedScope(scope)).toEqual(scope)
  for (const invalid of [{}, { ...scope, areas: [] }, { ...scope, contracts: [1] }])
    expect(() => reviewedScope(invalid)).toThrow('owned paths')
})

test('verified completion requires independent PR and main runs for the exact revisions', () => {
  const merged = {
    ...task,
    completed: true,
    prs: [
      {
        final: true,
        base: 'main',
        state: 'MERGED',
        integrated: 'merge',
        head: 'candidate',
        branch: 'feat/example',
      },
    ],
  }
  const lookup = (headBranch, headSha, event) => ({
    headBranch,
    headSha,
    event,
    workflowName: 'Quality gates',
    status: 'completed',
    conclusion: 'success',
  })
  expect(verifiedIntegration(merged, lookup)).toBe(true)
  for (const failed of ['candidate', 'merge'])
    expect(
      verifiedIntegration(merged, (branch, sha, event) =>
        sha === failed ? undefined : lookup(branch, sha, event),
      ),
    ).toBe(false)
  expect(
    verifiedIntegration(merged, (branch, _sha, event) => lookup(branch, 'another', event)),
  ).toBe(false)
})
