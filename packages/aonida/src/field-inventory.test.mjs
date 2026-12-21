import { readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'
import * as fields from './fields.js'

test('the inventory lists each public field factory exactly once', () => {
  const inventory = readFileSync(new URL('../../../docs/aonida/field-inventory.md', import.meta.url), 'utf8')
  const rows = [...inventory.matchAll(/^\| `(\w+)` \|/gm)].map(match => match[1])
  expect(rows.sort()).toEqual(Object.keys(fields).sort())
  expect(inventory).toContain(`${rows.length} named exports`)
  for (const factory of Object.values(fields)) expect(typeof factory).toBe('function')
})

test('matrix columns stay aligned and restricted presets do not advertise exposure', () => {
  const inventory = readFileSync(new URL('../../../docs/aonida/field-inventory.md', import.meta.url), 'utf8')
  for (const line of inventory.split('\n').filter(line => line.startsWith('| `'))) {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim())
    expect(cells, cells[0]).toHaveLength(13)
    if (['`iban`', '`signature`', '`taxId`'].includes(cells[0])) {
      expect([cells[4], cells[5], cells[8], cells[10], cells[12]]).toEqual(['no / no', '—', 'fixed', 'D', 'D'])
    }
  }
})
