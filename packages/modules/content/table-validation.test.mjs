import { expect, test } from 'vite-plus/test'
import { createTableColumnId, createTableRowId } from 'aonida/models/identity'
import { validateValue } from './validation.js'

const field = { name: 'grid', path: 'grid', type: 'table', dataType: 'json' }
const column = (type, config = {}) => ({
  id: createTableColumnId(),
  type,
  label: 'Heading',
  ...config,
})
const row = (cells) => ({ id: createTableRowId(), cells })
const validate = (value, config = {}, options = {}) =>
  validateValue({ ...field, ...config }, value, 'grid', {
    complete: true,
    defaults: true,
    ...options,
  })
const option = { value: 'draft', label: 'Draft' }
function reject(value, path, reason, config) {
  expect(() => validate(value, config)).toThrow(
    expect.objectContaining({
      code: 'INVALID_OPERATION',
      validation: expect.objectContaining({ path: 'grid' + path, reason }),
    }),
  )
}

test('dynamic column and row identities survive display reordering and select labels stay separate from values', () => {
  const name = column('text', { minLength: 1, maxLength: 8, required: true })
  const cost = column('number', { min: 0, max: 10 })
  const status = column('select', { options: [option] })
  const flag = column('checkbox')
  const columns = [name, cost, status, flag]
  const rows = [
    row({ [name.id]: 'Entry', [cost.id]: 0, [status.id]: 'draft', [flag.id]: false }),
    row({ [name.id]: 'Next', [cost.id]: 10 }),
  ]
  const source = { columns, rows }
  const saved = validate(source)
  expect(saved).toEqual(source)
  const rearranged = { columns: [...saved.columns].reverse(), rows: [...saved.rows].reverse() }
  expect(validate(rearranged)).toEqual(rearranged)
  expect(saved.rows[0].cells[status.id]).toBe('draft')
  expect(validate(saved)).toEqual(saved)
})

test('new identities are generated once and unknown row or column identities are never silently remapped', () => {
  const initial = validate(
    { columns: [{ label: 'Text', type: 'text' }], rows: [{ cells: {} }, { cells: {} }] },
    {},
    { generateIdentifiers: true },
  )
  const [a, b] = initial.rows
  const [c] = initial.columns
  expect(a.id).not.toBe(b.id)
  expect(c.id).toMatch(/^col_/)
  expect(validate(initial)).toEqual(initial)
  reject({ ...initial, rows: [a, a] }, '.rows[1].id', 'duplicateItem')
  reject({ ...initial, columns: [c, c] }, '.columns[1].id', 'duplicateItem')
  reject({ ...initial, rows: [{ ...a, id: c.id }] }, '.rows[0].id', 'invalidIdentity')
  reject({ ...initial, columns: [{ ...c, id: a.id }] }, '.columns[0].id', 'invalidIdentity')
  reject(
    { columns: [], rows: [row({ [c.id]: 'retained' })] },
    '.rows[0].cells.' + c.id,
    'unknownField',
  )
  reject({ ...initial, rows: [{ ...a, extra: true }] }, '.rows[0].extra', 'unknownField')
  reject({ ...initial, extra: true }, '.extra', 'unknownField')
})

test('editor-defined columns reject incompatible constraints, duplicate choices and undeclared configuration', () => {
  const check = (input, key = '', reason = 'invalidColumnConfig', config) =>
    reject({ columns: [input], rows: [] }, '.columns[0]' + key, reason, config)
  check(column('text', { defaultValue: 'x' }), '.defaultValue', 'unknownField')
  check(column('number'), '.type', 'invalidColumnType', { allowedColumnTypes: ['text'] })
  check(column('relationship'), '.type', 'invalidColumnType')
  for (const label of ['  ', 'x'.repeat(121)])
    check(column('text', { label }), '.label', 'invalidColumnLabel')
  check(column('text', { required: 1 }), '.required')
  check(column('number', { min: 4, max: 3 }))
  check(column('number', { max: Infinity }))
  check(column('text', { min: 0 }))
  check(column('text', { minLength: 9, maxLength: 8 }))
  check(column('number', { maxLength: 2 }), '.maxLength')
  check(column('textarea', { minLength: -1 }), '.minLength')
  check(column('text', { options: [option] }), '.options')
  for (const options of [[], undefined, Array(101).fill(option)])
    check(column('select', { options }), '.options')
  for (const bad of [
    option,
    { value: 'other', label: ' ' },
    { value: 'other', label: 'Other', internal: true },
  ])
    check(column('select', { options: [option, bad] }), '.options[1]')
})

test('cell failures identify the exact row and stable column without accepting display labels as option keys', () => {
  for (const [c, value, reason] of [
    [column('text', { required: true }), undefined, 'required'],
    [column('number', { required: true }), null, 'required'],
    [column('textarea', { maxLength: 2 }), 'abc', 'maxLength'],
    [column('select', { options: [option] }), 'Draft', 'invalidOption'],
    [column('link'), 'javascript:alert(1)', 'invalidLink'],
    [column('date'), '2025-02-29', 'invalidDate'],
    [column('datetime'), '2026-04-03T11:00:00', 'invalidDateTime'],
  ]) {
    reject({ columns: [c], rows: [row({ [c.id]: value })] }, '.rows[0].cells.' + c.id, reason)
  }
})

test('capacity checks include empty cells and measure the normalized payload in UTF-8 bytes', () => {
  const columns = Array.from({ length: 100 }, () => column('text'))
  const rows = Array.from({ length: 100 }, () => row({}))
  expect(validate({ columns, rows }).rows).toHaveLength(100)
  reject({ columns, rows: [...rows, row({})] }, '', 'payloadTooLarge')
  reject({ columns, rows: [] }, '.columns', 'maxColumns', { maxColumns: 99 })
  reject({ columns: [], rows }, '.rows', 'maxRows', { maxRows: 99 })
  reject({ rows: [] }, '.columns', 'invalidList')
  reject({ columns: [], rows: {} }, '.rows', 'invalidList')
  const c = columns[0]
  const data = (value) => ({ columns: [c], rows: [row({ [c.id]: value })] })
  expect(validate(data('a'.repeat(700000))).rows).toHaveLength(1)
  reject(data('界'.repeat(700000)), '', 'payloadTooLarge')
})
