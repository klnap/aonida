import { expect, test } from 'vite-plus/test'
import { select } from './task-selection.mjs'

const task = (id, status, areas = []) => ({ id, status, areas, conflicts: [], pending: [] })
test('remote waits release implementation slots while preventing overlap and excess concurrency', () => {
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
  expect(select(tasks).next).toBeNull()
  expect(select(tasks, 3).next).toBe('free')
  tasks.push(task('build', 'verifying'))
  expect(select(tasks, 3).next).toBeNull()
  expect(() => select(tasks, -1)).toThrow(/capacity/)
})

test('PR capacity and hierarchical contract overlap are explicit', () => {
  const waiting = [1, 2, 3].map((pr) => ({ ...task('pr' + pr, 'pr_pending'), pr }))
  const pending = Array.from({ length: 100 }, (_, i) => ({
    ...task('blocked' + i, 'queued'),
    pending: ['wait'],
  }))
  const result = select([...waiting, ...pending, task('last', 'ready')], 3, false, 5)
  expect(result).toMatchObject({ limit: 3, next: 'last', openPRs: 3, prLimit: 5 })
  expect(select([...waiting, ...pending, task('last', 'ready')], 3)).toMatchObject({
    limit: 2,
    next: 'last',
    openPRs: 3,
    canOpenPR: false,
  })
  expect(result.canOpenPR).toBe(true)
  expect(() => select([], 2, false, 6)).toThrow(/PR capacity/)
  expect(
    select([{ ...task('blocked-pr', 'blocked'), pr: 4 }, task('last', 'ready')], 2, false, 1),
  ).toMatchObject({ openPRs: 1, canOpenPR: false })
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
