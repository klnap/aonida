import { expect, test } from 'vite-plus/test'
import {
  inspectQueue,
  projectInventory,
  checkStart,
  lifecycleUpdate,
  reviewedScope,
  verifiedIntegration,
} from './github-work.mjs'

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

const projectRows = () =>
  [
    {
      ...task,
      number: 10,
      planningId: 'EPIC-01',
      epic: true,
      parent: null,
      childCount: 2,
      status: 'In Progress',
    },
    { ...task, number: 11, planningId: 'DX-11', parent: 10 },
    { ...task, number: 12, planningId: 'DX-12', parent: 10 },
  ].map((t) => ({
    ...t,
    nodeId: 'node' + t.number,
    itemId: 'card' + t.number,
    owner: true,
    complete: true,
    childrenReady: true,
    dependencies: [],
  }))
const snapshot = (rows, refs = new Map(), state = local) =>
  projectInventory({ list: () => rows }, refs, state, (items) => items)

test('only project cards enter discovery and unavailable data cannot trigger issue search', () => {
  const rows = projectRows()
  const outside = { ...rows[1], number: 90, priority: 'Critical' }
  const tasks = projectInventory({ list: () => rows }, new Map(), local, (items) =>
    [...rows, outside].filter((t) => items.some((item) => item.number === t.number)),
  )
  expect(inspectQueue(tasks, local).next).toBe(11)
  const unavailable = () => {
    throw Error('project offline')
  }
  expect(() =>
    projectInventory({ list: unavailable }, new Map(), local, () => {
      throw Error('fallback')
    }),
  ).toThrow('project offline')
  expect(() => snapshot(rows.slice(0, 2))).toThrow('hierarchy')
  expect(() => snapshot(rows.map((r) => ({ ...r, priority: null })))).toThrow('metadata')
  rows[1].deferred = true
  rows[2].status = 'Backlog'
  expect(inspectQueue(snapshot(rows), local).next).toBeNull()
})

test('recovery requires a bound claim and matching checkpoint before returning owned work', () => {
  const rows = projectRows()
  const refs = new Map([
    ['planning-DX-11', { state: 'bound', number: 11 }],
    ['issue-11', { state: 'held' }],
  ])
  const state = {
    ...local,
    tasks: [{ issue: 11, itemId: 'card11', parent: 10, status: 'pr_pending', action: 'Verify PR' }],
  }
  const interrupted = snapshot(rows, refs, local)
  expect(inspectQueue(interrupted, local).recovery).toMatchObject([
    { number: 11, local: [], nextAction: expect.stringContaining('No local checkpoint') },
  ])
  expect(() => inspectQueue(interrupted, local, 11)).toThrow('owned')
  const tasks = snapshot(rows, refs, state)
  expect(inspectQueue(tasks, state).next).toBe(12)
  expect(inspectQueue(tasks, state, 11).selected).toMatchObject({
    number: 11,
    parent: 10,
    nextAction: 'Verify PR',
  })
  expect(() => inspectQueue(tasks, state, 12)).toThrow('owned')
  state.tasks[0].itemId = 'replaced'
  expect(() => inspectQueue(snapshot(rows, refs, state), state, 11)).toThrow('owned')
})

test('only approved dependency blocks can advance after released integration, never via closure alone', () => {
  const rows = projectRows()
  Object.assign(rows[1], { status: 'Done', closed: true, closureVerified: true, completed: true })
  Object.assign(rows[2], {
    status: 'Blocked',
    approvedAfterDependencies: true,
    dependencies: [{ repository: 'klnap/aonida', number: 11 }],
  })
  const refs = new Map([
    ['planning-DX-11', { state: 'bound', number: 11 }],
    ['issue-11', { state: 'held' }],
  ])
  const advance = () => inspectQueue(snapshot(rows, refs), local).advance
  expect(advance()).toEqual([])
  refs.set('issue-11', { state: 'released' })
  expect(advance()).toEqual([12])
  rows[2].approvedAfterDependencies = false
  expect(advance()).toEqual([])
  rows[1].dependencies = [{ repository: 'klnap/aonida', number: 12 }]
  expect(() => snapshot(rows, refs)).toThrow('Cyclic')
})

test('completed children alone do not qualify the Epic integration', () => {
  const rows = projectRows()
  const refs = new Map()
  for (const t of rows.slice(1)) {
    Object.assign(t, { closed: true, closureVerified: true, status: 'Done', completed: true })
    refs.set('planning-' + t.planningId, { state: 'bound', number: t.number })
    refs.set('issue-' + t.number, { state: 'released' })
  }
  expect(verifiedIntegration(snapshot(rows, refs)[0])).toBe(false)
  rows[0].completed = true
  expect(verifiedIntegration(snapshot(rows, refs)[0])).toBe(false)
  rows[1].status = 'In Review'
  expect(snapshot(rows, refs)[0].completed).toBe(false)
})

test('start cannot bypass the highest ranked eligible issue', () => {
  const critical = { ...task, number: 43, planningId: 'DX-03', priority: 'Critical' }
  expect(() => checkStart(task, local, 'feat/example', false, [task, critical])).toThrow(
    /not available/,
  )
})

test('dependent work waits for every Epic child regardless of inventory order', () => {
  const [epic, first, second] = projectRows()
  Object.assign(epic, { closed: true, closureVerified: true, completed: true, status: 'Done' })
  const other = {
    ...epic,
    number: 20,
    planningId: 'EPIC-02',
    childCount: 1,
    nodeId: 'node20',
    itemId: 'card20',
    closed: false,
    completed: false,
    status: 'In Progress',
  }
  const dependent = {
    ...first,
    number: 21,
    planningId: 'DX-21',
    parent: 20,
    nodeId: 'node21',
    itemId: 'card21',
    dependencies: [{ repository: 'klnap/aonida', number: 10 }],
  }
  const rows = [dependent, other, epic, first, second]
  for (const inventory of [rows, [...rows].reverse()]) {
    const current = snapshot(inventory).find((t) => t.number === 21)
    expect(current.dependenciesReady).toBe(false)
  }
})
