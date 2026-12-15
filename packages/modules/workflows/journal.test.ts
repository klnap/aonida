import { z } from 'zod'
import { schemaIdentity } from './journal.js'
import { test, expect } from 'vite-plus/test'
import { commandKey, digest, encode, mayRetry, Incompatible } from './journal.js'

test('business retries require explicit classification and remaining budget', () => {
  for (const mode of ['local','external','idempotent','event','sleep','frame'] as const) {
    for (const prior of [1,2,3,4]) {
      expect(mayRetry(mode, false, prior)).toBe(false)
      expect(mayRetry(mode, true, prior)).toBe(['local','idempotent'].includes(mode) && prior <= 2)
    }
  }
})
test('journal identities preserve structure and reject invalid keys or lossy snapshots', () => {
  expect(commandKey(['x','y'],'z')).toBe('["x","y","z"]')
  expect(commandKey(['x/y'],'z')).not.toBe(commandKey(['x','y'],'z'))
  for (const label of ['', '$', '$internal', 'a'.repeat(181)]) expect(() => commandKey([],label)).toThrow(Incompatible)
  expect(commandKey(Array(16).fill('c'),'a'.repeat(180))).toBeTruthy()
  expect(() => commandKey(Array(17).fill('c'),'k')).toThrow()
  expect(digest({ b: 0, a: 1 })).toEqual(digest({ a: 1, b: 0 }))
  expect(digest([2,1])).not.toEqual(digest([1,2]))
  expect(encode('é',4)).toBe('"é"')
  expect(() => encode('é',3)).toThrow()
  for (const bad of [NaN, Infinity, undefined, [undefined], { bad: undefined }, new Date(), -0]) expect(() => encode(bad)).toThrow()
})

test('replay compares parser constraints as well as action names', () => {
  expect(schemaIdentity(z.string().min(2),'input')).not.toBe(schemaIdentity(z.string().min(3),'input'))
})
