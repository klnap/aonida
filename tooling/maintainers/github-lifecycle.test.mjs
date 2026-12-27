import { expect, test } from 'vite-plus/test'
import { nextStatus, planningId, selectReady } from './github-lifecycle.mjs'

const ready = (overrides = {}) => ({
  number: 10,
  planningId: 'CORE-01',
  priority: 'Medium',
  status: 'Ready',
  closed: false,
  claimed: false,
  dependenciesReady: true,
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
