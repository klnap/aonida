import { expect, test } from 'vite-plus/test'
import { activityAge } from './team-activity-time.js'

test('activity expires locally, independently of refresh, in every time zone', () => {
  const instant = '2027-03-28T01:59:30+01:00'
  const age = (delta: number) => activityAge(instant, Date.parse(instant) + delta)
  expect(age(0)).toBe(0)
  expect(age(299999)).toBe(4)
  expect(age(300000)).toBe(5)
  expect(age(3599999)).toBe(59)
  expect(age(3600000)).toBeUndefined()
  expect(age(-120000)).toBeUndefined()
  expect(activityAge('invalid', 0)).toBeUndefined()
  expect(activityAge(undefined, 0)).toBeUndefined()
})
