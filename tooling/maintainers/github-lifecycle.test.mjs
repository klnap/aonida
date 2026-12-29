import { expect, test } from 'vite-plus/test'
import { explainSelection, nextStatus, planningId, selectReady } from './github-lifecycle.mjs'

const ready = (overrides = {}) => ({
  number: 10,
  planningId: 'CORE-01',
  priority: 'Medium',
  status: 'Ready',
  closed: false,
  claimed: false,
  dependenciesReady: true,
  complete: true,
  prs: [],
  trusted: true,
  ...overrides,
})

const openPR = (overrides = {}) => ({ state: 'OPEN', draft: false, base: 'main', ...overrides })

test('planning IDs are parsed only from a valid leading title marker', () => {
  expect(planningId('[CORE-01] Unify configuration')).toBe('CORE-01')
  expect(planningId('[INFRA-12] Provision builds')).toBe('INFRA-12')
  for (const title of [
    undefined,
    '',
    'CORE-01 without marker',
    '[core-01] lowercase',
    '[CORE-1] short',
    '[CORE-01]',
  ])
    expect(planningId(title)).toBeNull()
})

test('explicit obstacle and verified final integration govern terminal status', () => {
  expect(nextStatus({ status: 'In Progress', blocked: true })).toBe('Blocked')
  expect(nextStatus({ status: 'In Review', closed: true, completed: true })).toBe('Done')
  expect(nextStatus({ status: 'In Review', closed: false, completed: true })).toBe('Backlog')
  expect(nextStatus({ status: 'In Review', closed: true, completed: false })).toBe('In Review')
  expect(nextStatus({ status: 'Done', closed: false })).toBe('Backlog')
})

test('approval and dependency changes never promote backlog, and held work stays in progress', () => {
  expect(nextStatus({ status: 'Backlog', dependenciesReady: true })).toBe('Backlog')
  expect(nextStatus({ status: 'Ready', dependenciesReady: false })).toBe('Backlog')
  expect(nextStatus({ status: 'Ready', claimed: true, dependenciesReady: true })).toBe(
    'In Progress',
  )
  expect(nextStatus({ status: 'Blocked', claimed: true, dependenciesReady: true })).toBe(
    'In Progress',
  )
  expect(nextStatus({ status: 'Blocked', blocked: true, claimed: true })).toBe('Blocked')
})

test('draft and closed PRs do not signal review, open review PRs do', () => {
  expect(nextStatus({ status: 'In Progress', prs: [openPR({ draft: true })] })).toBe('In Progress')
  expect(nextStatus({ status: 'In Progress', prs: [openPR()] })).toBe('In Review')
  expect(
    nextStatus({ status: 'In Review', prs: [{ state: 'CLOSED', draft: false, base: 'main' }] }),
  ).toBe('In Review')
  expect(
    nextStatus({ status: 'In Progress', prs: [{ state: 'MERGED', draft: false, base: 'main' }] }),
  ).toBe('In Review')
  expect(
    nextStatus({
      status: 'In Review',
      claimed: true,
      prs: [{ state: 'MERGED', draft: false, base: 'main', final: false }],
    }),
  ).toBe('In Progress')
  expect(nextStatus({ status: 'In Review', claimed: true, prs: [openPR({ draft: true })] })).toBe(
    'In Progress',
  )
  expect(
    nextStatus({
      status: 'In Review',
      claimed: true,
      prs: [{ state: 'CLOSED', draft: false, base: 'main' }],
    }),
  ).toBe('In Progress')
})

test('an issue stays in review while any linked PR remains, including stacked changes', () => {
  expect(
    nextStatus({
      status: 'In Review',
      prs: [
        { state: 'MERGED', draft: false, base: 'main', final: false },
        openPR({ base: 'feat/parent' }),
      ],
    }),
  ).toBe('In Review')
  expect(
    nextStatus({
      status: 'In Review',
      prs: [{ state: 'MERGED', draft: false, base: 'main', final: true }],
      completed: false,
    }),
  ).toBe('In Review')
})

test('ready selection requires trusted approval and complete dependencies, then sorts by priority', () => {
  const tasks = [
    ready({ number: 3, planningId: 'CORE-03', priority: 'Low' }),
    ready({ number: 2, planningId: 'CORE-02', priority: 'Critical' }),
    ready({ number: 1, planningId: 'CORE-04', priority: 'High' }),
    ready({ number: 4, planningId: 'CORE-05', trusted: false }),
    ready({ number: 5, planningId: 'CORE-06', dependenciesReady: false }),
    ready({ number: 6, planningId: 'CORE-07', claimed: true }),
    ready({ number: 7, planningId: 'CORE-08', prs: [openPR()] }),
    ready({ number: 8, planningId: 'CORE-09', closed: true }),
    ready({ number: 9, planningId: 'CORE-10', prs: [{ state: 'MERGED' }] }),
    ready({ number: 10, planningId: 'CORE-11', prs: [{ state: 'CLOSED' }] }),
  ]
  expect(selectReady(tasks).map(({ number }) => number)).toEqual([2, 1, 9, 10, 3])
})

test('duplicate planning IDs or issue numbers invalidate the whole selection', () => {
  expect(selectReady([ready(), ready({ number: 11 })])).toEqual([])
  expect(selectReady([ready(), ready({ planningId: 'INFRA-02' })])).toEqual([])
  expect(selectReady([ready(), ready({ number: 10, planningId: 'INFRA-02' })])).toEqual([])
  expect(selectReady([ready({ trusted: undefined })])).toEqual([])
  expect(selectReady([ready({ planningId: undefined })])).toEqual([])
  expect(selectReady([ready({ planningId: 'invalid' })])).toEqual([])
})

test('active Epic children rank first, dormant Epic children remain eligible, and Epics are never selected', () => {
  const active = ready({
    number: 30,
    planningId: 'CORE-30',
    epic: true,
    parent: null,
    status: 'In Progress',
    privateTicket: 'epic-secret',
  })
  const dormant = ready({
    number: 32,
    planningId: 'CORE-32',
    epic: true,
    parent: null,
    priority: 'Low',
  })
  const activeChild = ready({ number: 31, planningId: 'CORE-31', parent: 30 })
  const dormantChild = ready({ number: 33, planningId: 'CORE-33', parent: 32 })
  const independent = ready({ number: 34, planningId: 'CORE-34', priority: 'High' })
  const tasks = [independent, dormantChild, dormant, activeChild, active]
  expect(selectReady(tasks).map(({ number }) => number)).toEqual([31, 33, 34])
  expect(selectReady([...tasks].reverse()).map(({ number }) => number)).toEqual([31, 33, 34])
  const explanation = explainSelection(tasks)
  expect(explanation.selected).toMatchObject({
    number: 31,
    reason: 'highest-ranked task in an active Epic',
  })
  expect(
    explanation.rejected.filter(({ reasons }) => reasons.includes('epic-is-container')),
  ).toHaveLength(2)
  expect(JSON.stringify(explanation)).not.toContain('epic-secret')
})

test('a blocked Epic prerequisite blocks its children while independent work remains selectable', () => {
  const epic = ready({
    number: 40,
    planningId: 'INFRA-40',
    epic: true,
    parent: null,
    dependenciesReady: false,
    dependencies: [{ repository: 'outside/other', number: 9 }],
  })
  const child = ready({ number: 41, planningId: 'INFRA-41', parent: 40 })
  const independent = ready({ number: 42, planningId: 'CORE-42', priority: 'Low' })
  const tasks = [epic, child, independent]
  expect(explainSelection(tasks).selected.number).toBe(42)
  expect(explainSelection(tasks).rejected.map(({ number, reasons }) => [number, reasons])).toEqual([
    [40, ['cross-repository-prerequisite', 'epic-is-container']],
    [41, ['parent-prerequisite-blocked']],
  ])
  expect(JSON.stringify(explainSelection(tasks))).not.toContain('outside/other')
})

test('claims and both in-progress and in-review Epics make their children highest priority', () => {
  for (const patch of [{ claimed: true }, { status: 'In Progress' }, { status: 'In Review' }]) {
    const epic = ready({ number: 50, planningId: 'DX-50', epic: true, parent: null, ...patch })
    const child = ready({ number: 51, planningId: 'DX-51', parent: 50 })
    const selected = explainSelection([child, epic]).selected
    expect(selected).toMatchObject({ number: 51, reason: 'highest-ranked task in an active Epic' })
  }
})

test('a blocked active Epic does not hide ready children of a dormant Epic', () => {
  const blockedActive = ready({
    number: 55,
    planningId: 'INFRA-55',
    epic: true,
    parent: null,
    status: 'Blocked',
    claimed: true,
  })
  const blockedChild = ready({ number: 56, planningId: 'INFRA-56', parent: 55 })
  const dormant = ready({ number: 57, planningId: 'CORE-57', epic: true, parent: null })
  const fallbackChild = ready({ number: 58, planningId: 'CORE-58', parent: 57 })
  const result = explainSelection([blockedActive, blockedChild, dormant, fallbackChild])
  expect(result.selected).toMatchObject({
    number: 58,
    reason: 'highest-ranked task in a dormant Epic',
  })
  expect(result.rejected.find(({ number }) => number === 56).reasons).toContain('parent-blocked')
})

test('cross-Epic hard dependencies hold the dependent until the prerequisite is complete', () => {
  const firstEpic = ready({
    number: 70,
    planningId: 'CORE-70',
    epic: true,
    parent: null,
    status: 'In Progress',
  })
  const secondEpic = ready({
    number: 71,
    planningId: 'DX-71',
    epic: true,
    parent: null,
    status: 'In Progress',
  })
  const prerequisite = ready({ number: 72, planningId: 'CORE-72', parent: 70 })
  const dependent = ready({
    number: 73,
    planningId: 'DX-73',
    parent: 71,
    dependenciesReady: false,
    dependencies: [{ repository: 'klnap/aonida', number: 72 }],
  })
  const held = explainSelection([firstEpic, secondEpic, dependent, prerequisite])
  expect(held.selected).toMatchObject({ number: 72 })
  expect(held.rejected.find(({ number }) => number === 73).reasons).toContain(
    'cross-epic-prerequisite',
  )
  const released = explainSelection([
    firstEpic,
    secondEpic,
    { ...prerequisite, closed: true, completed: true },
    { ...dependent, dependenciesReady: true },
  ])
  expect(released.selected).toMatchObject({ number: 73 })
})

test('Critical work immediately overrides Epic priority and active Epic focus', () => {
  const active = ready({
    number: 80,
    planningId: 'CORE-80',
    epic: true,
    parent: null,
    status: 'In Progress',
  })
  const activeChild = ready({ number: 81, planningId: 'CORE-81', parent: 80, priority: 'Low' })
  const critical = ready({ number: 82, planningId: 'SEC-82', priority: 'Critical' })
  expect(selectReady([active, activeChild, critical]).map(({ number }) => number)).toEqual([82, 81])
  expect(explainSelection([active, activeChild, critical]).selected).toMatchObject({
    number: 82,
    reason: 'highest-ranked Critical task',
  })
})

test('rootless non-Epics, incomplete evidence and completed work are rejected without leaking fields', () => {
  const rootless = ready({
    number: 60,
    planningId: 'CORE-60',
    parent: null,
    privateTicket: 'secret-ticket',
  })
  const incomplete = ready({ number: 61, planningId: 'CORE-61', complete: false })
  const completed = ready({ number: 62, planningId: 'CORE-62', completed: true })
  expect(selectReady([rootless, incomplete, completed])).toEqual([])
  const explanation = explainSelection([rootless, incomplete, completed])
  expect(explanation.selected).toBeNull()
  expect(explanation.rejected.map(({ number, reasons }) => [number, reasons])).toEqual([
    [60, ['rootless-project-item']],
    [61, ['incomplete-evidence']],
    [62, ['closed-or-completed']],
  ])
  expect(JSON.stringify(explanation)).not.toContain('secret-ticket')
  expect(selectReady([ready({ parent: undefined })]).map(({ number }) => number)).toEqual([10])
})

test('choose the approved Epic before child priority and keep Dashboard last', () => {
  const epic = ready({ number: 80, planningId: 'EPIC-01', epic: true, parent: null })
  const second = { ...epic, number: 81, planningId: 'EPIC-02' }
  const backlog = { ...epic, number: 82, planningId: 'EPIC-03', status: 'Backlog' }
  const low = ready({ number: 90, planningId: 'CORE-90', parent: 80, priority: 'Low' })
  const high = ready({ number: 89, planningId: 'DX-89', parent: 81, priority: 'High' })
  const dashboard = { ...high, number: 88, planningId: 'DASH-88', parent: 80 }
  const pending = { ...high, number: 87, planningId: 'DX-87', parent: 82 }
  const tasks = [pending, high, dashboard, second, backlog, low, epic]
  for (const inventory of [tasks, [...tasks].reverse()])
    expect(selectReady(inventory).map((t) => t.number)).toEqual([90, 89, 88])
})
