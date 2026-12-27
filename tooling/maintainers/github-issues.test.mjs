import { expect, test } from 'vite-plus/test'
import { register, readIssues, reconcile } from './github-issues.mjs'
import { selectReady } from './github-lifecycle.mjs'

const pageInfo = { hasNextPage: false }
const connection = (...nodes) => ({ nodes, pageInfo })
const input = { title: '[DX-01] Improve coordination', body: 'Work scope' }
const row = {
  id: 'I',
  number: 42,
  title: input.title,
  author: { login: 'klnap' },
  closed: false,
  blockedBy: connection(),
  subIssuesSummary: { total: 0, completed: 0 },
  closedByPullRequestsReferences: connection(),
  timelineItems: connection(),
}
const read = (issue) =>
  readIssues(() => ({ data: { repository: { id: 'R_kgDOWJMzvA', issues: connection(issue) } } }))
const linked = { number: 42, nodeId: 'I', planningId: 'DX-01', status: 'Ready', priority: 'High' }
const claims = new Map([['planning-DX-01', { state: 'bound', number: 42 }]])

test('only uniquely bound approved and dependency-ready work can be selected', () => {
  const ready = (issues, items = [linked], refs = claims, local = []) =>
    selectReady(reconcile(issues, items, refs, local))
  expect(ready(read(row))).toHaveLength(1)
  expect(ready(read(row), [])).toEqual([])
  expect(ready(read(row), [linked], new Map())).toHaveLength(1)
  expect(ready(read({ ...row, author: { login: 'external' } }), [linked], new Map())).toEqual([])
  expect(ready(read(row), [{ ...linked, nodeId: 'other' }])).toEqual([])
  for (const mapping of [{ state: 'held' }, { state: 'bound', number: 43 }])
    expect(ready(read(row), [linked], new Map([['planning-DX-01', mapping]]))).toEqual([])
  expect(ready(read(row), [linked], claims, [{ issue: 42 }])).toEqual([])
  expect(
    ready(read({ ...row, blockedBy: connection({ closed: true, stateReason: 'NOT_PLANNED' }) })),
  ).toEqual([])
  expect(
    ready(read({ ...row, blockedBy: { ...connection(), pageInfo: { hasNextPage: true } } })),
  ).toEqual([])
  expect(ready([...read(row), ...read({ ...row, number: 43 })])).toEqual([])
  expect(ready(read(row), [linked], new Map([...claims, ['issue-42', { state: 'held' }]]))).toEqual(
    [],
  )
})

test('only verified linked final integration into main can complete an issue', () => {
  const pr = {
    number: 50,
    state: 'MERGED',
    authorAssociation: 'OWNER',
    baseRefName: 'main',
    isDraft: false,
  }
  const final = {
    ...row,
    closed: true,
    stateReason: 'COMPLETED',
    closedByPullRequestsReferences: connection({
      number: 50,
      repository: { nameWithOwner: 'klnap/aonida' },
    }),
    timelineItems: connection({ isCrossRepository: false, source: pr }),
  }
  expect(read(final)[0].completed).toBe(true)
  for (const patch of [
    { closed: false },
    { closedByPullRequestsReferences: connection() },
    { subIssuesSummary: { total: 2, completed: 1 } },
    { timelineItems: connection({ isCrossRepository: true, source: pr }) },
    {
      timelineItems: connection({
        isCrossRepository: false,
        source: { ...pr, baseRefName: 'stack' },
      }),
    },
  ])
    expect(read({ ...final, ...patch })[0].completed).toBe(false)
})

test('a lost creation response cannot cause another POST or bind an untrusted issue', () => {
  let state = null,
    posts = 0,
    issues = []
  const context = {
    secret: 'local',
    list: () => issues,
    claims: {
      inspect: () => state,
      acquire: () => {
        state = { state: 'held' }
      },
      assertOwner: () => true,
      bind: (_key, _secret, number) => {
        state = { state: 'bound', number }
      },
    },
    request: () => {
      posts++
      throw Error('offline')
    },
  }
  expect(() => register(input, context)).toThrow('offline')
  expect(() => register(input, context)).toThrow('unknown')
  issues = read({ ...row, author: { login: 'external' } })
  expect(() => register(input, context)).toThrow('Conflicting')
  issues = read(row)
  expect(register(input, context).number).toBe(42)
  expect(register(input, context).number).toBe(42)
  expect(posts).toBe(1)
})

test('binds only the existing planning handoff without creating or rewriting issues', () => {
  const task = { number: 42, planningId: 'DX-01' }
  const bindings = []
  const context = {
    secret: 'private',
    claims: {
      inspect: () => null,
      acquire: () => {},
      assertOwner: () => true,
      bind: (key, _secret, number) => bindings.push([key, number]),
    },
    request: () => {
      throw Error('Unexpected API write')
    },
    list: () => read(row),
  }
  expect(register(task, context).number).toBe(42)
  for (const rows of [[], read({ ...row, number: 43 }), read({ ...row, closed: true })])
    expect(() => register(task, { ...context, list: () => rows })).toThrow('approved issue')
  expect(bindings).toEqual([['planning-DX-01', 42]])
})
