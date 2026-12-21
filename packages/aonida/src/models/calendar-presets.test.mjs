import { expect, test } from 'vite-plus/test'
import { partialDate, year, month, recurrence, schedule, occurrences, isOpenAt } from './calendar.js'
import { Model } from './declarations.js'
import { compileAppSchema } from '../application/app-services.js'
import { validateCandidate } from './validation.js'

test('EDTF subset preserves precision, checks calendar dates, qualifiers and interval order', async () => {
  const field = partialDate({ approximate: true, uncertain: true })
  for (const input of ['1987', '1987-05', '1987-05-21', '1987~', '1987?', '1980/1989', '2024-02-29%'])
    expect(field.validate.parse(input)).toBe(input)
  for (const input of ['1987-02-29', '1980/1979', '1987-13', '1987~?', '1987/'])
    expect(field.validate.safeParse(input).success).toBe(false)
  expect(year().validate.safeParse('1987-01').success).toBe(false)
  expect(month().validate.parse('1987-01')).toBe('1987-01')
  const schema = compileAppSchema({ models: [Model.collection({ name: 'museum', fields: { origin: field } })] })
  await expect(validateCandidate(schema.models[0], { origin: '1987-13' }, 'create')).rejects.toMatchObject({ validation: { path: 'document.origin' } })
})

test('bounded UTC recurrences skip invalid dates before COUNT and exclusions', () => {
  const rule = { start: '2024-01-31T12:00:00Z', count: 3, frequency: 'monthly', exceptions: ['2024-03-31T12:00:00Z'] }
  expect(occurrences(rule, 10)).toEqual([rule.start, '2024-05-31T12:00:00Z'])
  expect(() => occurrences(rule, 1001)).toThrow()
  expect(occurrences({ start: '2024-02-29T00:00:00Z', frequency: 'yearly' }, 2)[1]).toBe('2028-02-29T00:00:00Z')
  expect(recurrence({ frequencies: ['daily'] }).validate.safeParse(rule).success).toBe(false)
  expect(recurrence({ exceptions: true }).validate.parse(rule)).toEqual(rule)
})

test('weekly schedules check cyclic boundaries and date overrides', () => {
  const timezone = 'Europe/Warsaw'
  const schema = schedule({ timezone, exceptions: true, multipleIntervals: true }).validate
  const weekly = { sat: [{ start: '23:00', end: '02:00' }] }
  expect(schema.safeParse({ weekly: { ...weekly, sun: 'allDay' } }).success).toBe(false)
  expect(schema.safeParse({ weekly, exceptions: { '2024-06-02': 'allDay' } }).success).toBe(false)
  expect(isOpenAt({ weekly }, timezone, new Date('2024-06-01T23:00Z'))).toBe(true)
  expect(isOpenAt({ weekly, exceptions: { '2024-06-01': 'closed' } }, timezone, new Date('2024-06-01T23:00Z'))).toBe(false)
  expect(() => schedule({ timezone: 'Mars/City' })).toThrow()
})

test('Warsaw spring gap and autumn fold evaluate actual instants', () => {
  const value = { weekly: { sun: [{ start: '02:00', end: '03:00' }] } }
  const open = time => isOpenAt(value, 'Europe/Warsaw', new Date(time))
  expect(open('2024-03-31T00:59Z')).toBe(false)
  expect(open('2024-03-31T01:00Z')).toBe(false)
  expect(open('2024-10-27T00:30Z')).toBe(true)
  expect(open('2024-10-27T01:30Z')).toBe(true)
})

test('zoned recurrence skips gaps before counting and preserves seconds, folds and UTC boundaries', () => {
  const rule = { timezone: 'Europe/Warsaw', frequency: 'daily', start: '2026-03-28T01:30:12Z', count: 2 }
  expect(occurrences(rule, 3)).toEqual([rule.start, '2026-03-30T00:30:12Z'])
  expect(occurrences({ ...rule, exceptions: [rule.start] }, 3)).toEqual(['2026-03-30T00:30:12Z'])
  expect(occurrences({ ...rule, start: '2026-10-24T00:30:12Z' }, 2)).toEqual([
    '2026-10-24T00:30:12Z', '2026-10-25T00:30:12Z',
  ])
  expect(occurrences({ ...rule, start: '2026-10-25T01:30:12Z' }, 1)).toEqual(['2026-10-25T01:30:12Z'])
  expect(occurrences({ ...rule, count: undefined, until: '2026-03-30T00:30:11Z' }, 3)).toEqual([rule.start])
  expect(() => occurrences({ ...rule, timezone: '+01:00' }, 1)).toThrow()
})
