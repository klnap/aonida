import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { validateValue } from '../../../modules/content/validation.js'

function field(type, defaultValue) {
  const input = { type, name: 'when', ...(defaultValue === undefined ? {} : { defaultValue }) }
  return compileAppSchema({
    models: [{ id: 'appointment', localization: 'none', fields: [input] }],
  }).models[0].fields[0]
}
const scenarios = [
  ['date', '2024-02-29', ['0000-01-01', '2023-02-29', '2024-04-31']],
  [
    'datetime',
    '2024-02-29T23:59:59.123456-03:30',
    [
      '2023-02-29T10:00:00Z',
      '2024-04-31T12:00:00+02:00',
      '2024-02-29T24:00:00Z',
      '2024-02-29T12:30:45+16:00',
      '2024-02-29T12:30:45',
    ],
  ],
]
for (const [type, valid, invalid] of scenarios) {
  test(type + ' defaults reject calendar normalization at schema compilation', () => {
    expect(field(type, valid).defaultValue).toBe(valid)
    for (const value of invalid)
      expect(() => field(type, value), value).toThrow(
        expect.objectContaining({ code: 'INVALID_FIELD' }),
      )
  })
  test(
    type + ' writes reject impossible dates before persistence and preserve valid precision',
    () => {
      const compiled = field(type)
      const check = (value) => validateValue(compiled, value, 'when', {})
      expect(check(valid)).toBe(valid)
      for (const value of invalid)
        expect(() => check(value), value).toThrow(
          expect.objectContaining({
            code: 'INVALID_OPERATION',
            validation: expect.objectContaining({ path: 'when' }),
          }),
        )
    },
  )
}
test('timestamp ranges compare instants across offsets and reject normalized endpoints', () => {
  const range = field('dateTimeRange')
  const check = (start, end) => validateValue(range, { start, end }, 'when', {})
  const early = '2024-03-01T01:00:00+02:00',
    late = '2024-02-29T23:30:00Z'
  expect(check(early, late)).toEqual({ start: early, end: late })
  for (const [a, b] of [
    [late, early],
    ['2024-02-28T00:00:00Z', '2024-02-30T12:00:00Z'],
  ])
    expect(() => check(a, b)).toThrow(expect.objectContaining({ code: 'INVALID_OPERATION' }))
})
