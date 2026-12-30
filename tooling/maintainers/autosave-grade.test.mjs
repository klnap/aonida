import { expect, test } from 'vite-plus/test'
import { gradeQueuedSave } from './autosave-grade.mjs'

test('queued save grading rejects stale, missing, reordered and duplicate effects', () => {
  const first = { data: { title: 'Morning' }, expectedVersion: 17 }
  const later = { data: { title: 'Evening' }, expectedVersion: 18, mode: 'autosave' }
  const grade = writes => gradeQueuedSave(writes, 'Morning', 'Evening')
  expect(() => grade([first, later])).not.toThrow()
  for (const writes of [
    [first],
    [first, later, later],
    [later, first],
    [first, { ...later, data: first.data }],
    [first, { ...later, expectedVersion: 17 }],
    [first, { ...later, mode: 'manual' }],
  ]) expect(() => grade(writes)).toThrow()
})
