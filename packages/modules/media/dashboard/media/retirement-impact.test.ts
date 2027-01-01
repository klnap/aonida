import { expect, test } from 'vite-plus/test'
import { assessMediaRetirement } from './retirement-impact.js'

test('media impact blocks when authorized active usages remain', () => {
  expect(assessMediaRetirement({ ready: true, working: 1, published: 0, historical: 3 })).toEqual({
    status: 'blocked', reason: 'active-use', message: 'media.retirementActiveUse',
  })
  expect(assessMediaRetirement({ ready: true, working: 0, published: 2, historical: 0 }).status).toBe('blocked')
})

test('media impact stays incomplete when coverage is unavailable or uses are only historical', () => {
  expect(assessMediaRetirement({ ready: false, working: 0, published: 0, historical: 0 })).toMatchObject({
    status: 'incomplete', reason: 'index-unavailable',
  })
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 1 })).toMatchObject({
    status: 'incomplete', reason: 'historical-use',
  })
})

test('media impact blocks when an authorized active release pins a historical use', () => {
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 1, pinned: 1 })).toEqual({
    status: 'blocked', reason: 'active-release', message: 'media.retirementActiveRelease',
  })
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 1 })).toMatchObject({
    status: 'incomplete', reason: 'historical-use',
  })
})

test('no visible use never proves permanent deletion is safe', () => {
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 0 })).toEqual({
    status: 'incomplete', reason: 'no-visible-use', message: 'media.retirementNoVisibleUse',
  })
})

test('server classifications distinguish history-only, unused, and restricted hidden use', () => {
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 1, retirement: 'history-only' })).toMatchObject({
    status: 'history-only', reason: 'historical-use',
  })
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 0, retirement: 'unused' })).toMatchObject({
    status: 'unused', reason: 'no-use',
  })
  expect(assessMediaRetirement({ ready: true, working: 0, published: 0, historical: 0, retirement: 'incomplete' })).toMatchObject({
    status: 'incomplete', reason: 'restricted-use',
  })
})
