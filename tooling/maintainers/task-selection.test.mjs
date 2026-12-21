import { expect, test } from 'vite-plus/test'
import { select } from './task-selection.mjs'

const task = (id, status, areas = []) => ({ id, status, areas, conflicts: [], pending: [] })
test('remote waits release implementation slots while blocking overlapping work', () => {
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

test('a busy PR queue reduces optional expansion, independent ready work remains discoverable', () => {
  const waiting = [1, 2, 3].map((pr) => ({ ...task('pr' + pr, 'pr_pending'), pr }))
  const pending = Array.from({ length: 100 }, (_, i) => ({
    ...task('blocked' + i, 'queued'),
    pending: ['wait'],
  }))
  const result = select([...waiting, ...pending, task('last', 'ready')], 3)
  expect(result).toMatchObject({ limit: 2, next: 'last', openPRs: 3 })
})
