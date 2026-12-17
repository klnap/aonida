import { expect, test } from 'vite-plus/test'
import { zonedLocalTimeToIso } from './zoned-time.js'

test('publication chooses the earlier instant in both hour and half-hour folds', () => {
  expect(zonedLocalTimeToIso('2026-10-25T02:30', 'Europe/Warsaw')).toBe('2026-10-25T00:30:00.000Z')
  expect(zonedLocalTimeToIso('2026-04-05T01:45', 'Australia/Lord_Howe')).toBe(
    '2026-04-04T14:45:00.000Z',
  )
})

test('the editor refuses missing wall times instead of silently shifting the publication', () => {
  expect(() => zonedLocalTimeToIso('2026-03-29T02:30', 'Europe/Warsaw')).toThrow(RangeError)
  expect(() => zonedLocalTimeToIso('2026-10-04T02:15', 'Australia/Lord_Howe')).toThrow(RangeError)
  expect(() => zonedLocalTimeToIso('2011-12-30T12:00', 'Pacific/Apia')).toThrow(RangeError)
  expect(zonedLocalTimeToIso('2026-10-04T02:30', 'Australia/Lord_Howe')).toBe(
    '2026-10-03T15:30:00.000Z',
  )
})

test('local dates preserve leap days and fractional offsets while rejecting rollover and embedded offsets', () => {
  expect(zonedLocalTimeToIso('2024-02-29T00:05', 'Asia/Kathmandu')).toBe('2024-02-28T18:20:00.000Z')
  for (const local of [
    '2025-02-29T12:00',
    '2026-06-31T12:00',
    '2026-05-01T24:00',
    '2026-05-01T12:00Z',
    '2026-05-01T12:00+02:00',
  ]) {
    expect(() => zonedLocalTimeToIso(local, 'UTC')).toThrow(RangeError)
  }
  expect(() => zonedLocalTimeToIso('2026-01-01T12:00', 'Invalid/Zone')).toThrow(RangeError)
})
