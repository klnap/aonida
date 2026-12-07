import { describe, expect, test } from 'bun:test'
import { parseLayoutPreference } from './layout.js'

describe('parseLayoutPreference', () => {
  test('accepts well-formed data', () => expect(parseLayoutPreference({ version: 1, zones: { main: ['fields'] }, hidden: [] })).toBeDefined())
  test.each([null, 'x', { version: 2, zones: {}, hidden: [] }, { version: 1, zones: [], hidden: [] }, { version: 1, zones: { main: [1] }, hidden: [] }, { version: 1, zones: { Main: [] }, hidden: [] }, { version: 1, zones: {}, hidden: ['A B'] }])(
    'rejects %j', raw => expect(parseLayoutPreference(raw)).toBeUndefined())
})
