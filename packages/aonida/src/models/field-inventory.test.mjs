import { readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'
import * as fields from '../fields.js'

test('the inventory lists each public field factory exactly once', () => {
  const inventory = readFileSync(new URL('../../../../docs/aonida/field-inventory.md', import.meta.url), 'utf8')
  const rows = [...inventory.matchAll(/^\| `(\w+)` \|/gm)].map(match => match[1])
  expect(rows.sort()).toEqual(Object.keys(fields).sort())
  expect(inventory).toContain(`${rows.length} named exports`)
  for (const factory of Object.values(fields)) expect(typeof factory).toBe('function')
})
