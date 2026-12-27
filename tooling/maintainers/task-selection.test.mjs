import { expect, test } from 'vite-plus/test'
import { admit, select, verificationLimit } from './task-selection.mjs'

const task = (id, status, areas = []) => ({ id, status, areas, conflicts: [], pending: [] })
test('remote waits release work while preventing overlap and respecting operator capacity', () => {
  const tasks = [
    { ...task('pr', 'pr_pending', ['schema']), pr: 4 },
    { ...task('merge', 'main_pending'), pr: 3 },
    task('ui', 'implementing', ['dashboard']),
    task('overlap', 'ready', ['dashboard']),
    task('sensitive', 'queued', ['schema']),
    { ...task('stale', 'ready'), conflicts: ['main'] },
    task('local-failure', 'blocked', ['persistence']),
    task('collision', 'ready', ['persistence']),
    task('free', 'ready'),
  ]
  expect(select(tasks)).toMatchObject({
    next: 'free',
    implementing: 1,
    openPRs: 1,
    integrating: true,
  })
  expect(select(tasks, 1).next).toBeNull()
  expect(select(tasks, 3, true).next).toBeNull()
  tasks.push(task('api', 'implementing'))
  expect(select(tasks).next).toBe('free')
  expect(select(tasks, 3).next).toBe('free')
  tasks.push(task('build', 'verifying'))
  expect(select(tasks, 3).next).toBe('free')
  expect(() => select(tasks, -1)).toThrow(/capacity/)
})

test('PR counts are advisory and hierarchical contract overlap is enforced', () => {
  const waiting = [1, 2, 3].map((pr) => ({ ...task('pr' + pr, 'pr_pending'), pr }))
  const pending = Array.from({ length: 100 }, (_, i) => ({
    ...task('blocked' + i, 'queued'),
    pending: ['wait'],
  }))
  const result = select([...waiting, ...pending, task('last', 'ready')], 3, false, 5)
  expect(result).toMatchObject({ limit: 3, next: 'last', openPRs: 3, prLimit: 5 })
  expect(select([...waiting, ...pending, task('last', 'ready')], 3)).toMatchObject({
    limit: 3,
    next: 'last',
    openPRs: 3,
    canOpenPR: true,
  })
  expect(result.canOpenPR).toBe(true)
  expect(() => select([], 2, false, -1)).toThrow(/PR capacity/)
  expect(
    select([{ ...task('blocked-pr', 'blocked'), pr: 4 }, task('last', 'ready')], 2, false, 1),
  ).toMatchObject({ openPRs: 1, canOpenPR: false, next: 'last' })
  const many = Array.from({ length: 12 }, (_, i) => ({
    ...task('pr-many-' + i, 'pr_pending'),
    pr: i + 10,
  }))
  expect(select([...many, task('unbounded', 'ready')])).toMatchObject({
    openPRs: 12,
    canOpenPR: true,
    next: 'unbounded',
  })
  expect(
    select([{ ...task('invalid', 'invalid'), invalid: true }, task('last', 'ready')]).next,
  ).toBeNull()
  expect(
    select([
      { ...task('owner', 'implementing'), contracts: ['packages/aonida/src/model'] },
      { ...task('overlap', 'ready'), contracts: ['packages/aonida/src'] },
      task('independent', 'ready'),
    ]).next,
  ).toBe('independent')
})

test('admission has no repository-wide implementation or PR ceiling', () => {
  const implementing = Array.from({ length: 8 }, (_, i) =>
    Object.assign(task('active-' + i, 'implementing', ['area-' + i]), {
      worktree: '/tree-' + i,
      branch: 'branch-' + i,
    }),
  )
  const prs = Array.from({ length: 8 }, (_, i) => ({
    ...task('pr-' + i, 'pr_pending'),
    pr: i + 1,
  }))
  expect(() =>
    admit(
      Object.assign(task('new-implementation', 'implementing', ['new-area']), {
        worktree: '/new-tree',
        branch: 'new-branch',
      }),
      [...implementing, ...prs],
    ),
  ).not.toThrow()
  expect(() =>
    admit(
      Object.assign(
        { ...task('new-pr', 'pr_pending'), pr: 20 },
        {
          worktree: '/pr-tree',
          branch: 'pr-branch',
        },
      ),
      [...implementing, ...prs],
    ),
  ).not.toThrow()
})

test('heavy checks use a separate CPU and memory budget, independent of writing and PRs', () => {
  const running = { ...task('build', 'verifying', ['a']), worktree: '/a', branch: 'a' }
  const next = { ...task('types', 'verifying', ['b']), worktree: '/b', branch: 'b' }
  const small = verificationLimit(8, 5 * 1024 ** 3)
  expect(small).toBe(1)
  expect(verificationLimit(1, 24 * 1024 ** 3)).toBe(1)
  expect(() => admit(next, [running], small)).toThrow(/verification is active/)
  expect(() => admit(next, [running], verificationLimit(12, 12 * 1024 ** 3))).not.toThrow()
  expect(() => admit({ ...next, areas: ['a/sub'] }, [running], 2)).toThrow(/Overlapping/)
  expect(select([running, task('free', 'ready')], 1, false, 0)).toMatchObject({
    next: 'free',
    canOpenPR: false,
  })
})
