import { describe, expect, test } from 'bun:test'
import type { DashboardCalendarEvent } from '@aonida/backend/dashboard-contract'
import { calendarDays, calendarEventSlice, formatEventTime, groupEvents, rangeFor, shiftDate } from './calendar-model.js'

const event = (id: string, at: string, type: DashboardCalendarEvent['type'] = 'publish', boundary?: 'start' | 'end'): DashboardCalendarEvent => ({
  id, type, title: id, at, timeZone: 'UTC', status: 'scheduled', models: ['article'], locales: ['en'], ...(boundary ? { boundary } : {}),
})

describe('editorial calendar date projection', () => {
  test('month and week views select complete periods across month and year boundaries', () => {
    expect(calendarDays('2027-01-01', 'week')).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ])
    expect(rangeFor('2027-01-01', 'week', 'Europe/Warsaw')).toEqual({
      from: '2026-12-27T23:00:00.000Z', to: '2027-01-03T23:00:00.000Z',
    })
  })

  test('month navigation is reversible at month ends and the range is half-open', () => {
    expect(shiftDate('2027-01-31', 'month', 1)).toBe('2027-02-01')
    expect(shiftDate(shiftDate('2027-01-31', 'month', 1), 'month', -1)).toBe('2027-01-01')
    expect(rangeFor('2026-12-31', 'month', 'UTC')).toEqual({
      from: '2026-11-30T00:00:00.000Z', to: '2027-01-04T00:00:00.000Z',
    })
  })

  test('week boundaries account for both DST gaps and repeated hours', () => {
    const spring = rangeFor('2026-03-08', 'week', 'America/New_York')
    expect(spring).toEqual({ from: '2026-03-02T05:00:00.000Z', to: '2026-03-09T04:00:00.000Z' })
    expect(Date.parse(spring.to) - Date.parse(spring.from)).toBe(167 * 60 * 60 * 1000)
    const autumn = rangeFor('2026-11-01', 'week', 'America/New_York')
    expect(autumn).toEqual({ from: '2026-10-26T04:00:00.000Z', to: '2026-11-02T05:00:00.000Z' })
    expect(Date.parse(autumn.to) - Date.parse(autumn.from)).toBe(169 * 60 * 60 * 1000)
  })

  test('agenda navigation advances one complete 30-day range', () => {
    const start = '2026-12-20'
    expect(shiftDate(shiftDate(start, 'agenda', 1), 'agenda', -1)).toBe(start)
    expect(calendarDays(start, 'agenda')).toHaveLength(30)
    expect(rangeFor(start, 'agenda', 'UTC')).toEqual({ from: '2026-12-20T00:00:00.000Z', to: '2027-01-19T00:00:00.000Z' })
  })

  test('each event is grouped once by its projected display-timezone day', () => {
    const first = event('before-midnight', '2027-01-01T07:59:00Z')
    const events = [first, event('after-midnight', '2027-01-01T08:01:00Z', 'unpublish'), first]
    const days = groupEvents(events, 'America/Los_Angeles')
    expect(days.get('2026-12-31')?.map(item => item.id)).toEqual(['before-midnight'])
    expect(days.get('2027-01-01')?.map(item => item.id)).toEqual(['after-midnight'])
    expect([...days.values()].flat()).toHaveLength(2)
  })

  test('overflow counts the events hidden at the current limit after expansion', () => {
    const events = Array.from({ length: 5 }, (_, index) => event(`event-${index}`, `2027-01-01T0${index}:00:00Z`))
    expect(calendarEventSlice(events, 3, false)).toMatchObject({ visible: events.slice(0, 3), hiddenCount: 2, canExpand: true })
    expect(calendarEventSlice(events, 3, true)).toMatchObject({ visible: events, hiddenCount: 2, canExpand: true })
    expect(calendarEventSlice(events.slice(0, 3), 3, false)).toMatchObject({ hiddenCount: 0, canExpand: false })
  })

  test('repeated local clock times remain distinguishable across a DST fold', () => {
    const first = '2026-11-01T05:30:00Z'
    const second = '2026-11-01T06:30:00Z'
    const days = groupEvents([event('first-0130', first), event('second-0130', second)], 'America/New_York')
    expect(days.get('2026-11-01')).toHaveLength(2)
    expect(formatEventTime(first, 'en-US', 'America/New_York')).not.toBe(formatEventTime(second, 'en-US', 'America/New_York'))
  })

  test('window start and end remain separate events in their actual periods', () => {
    const boundaries = [event('window:start', '2026-12-31T23:30:00Z', 'publish', 'start'), event('window:end', '2027-01-02T00:30:00Z', 'unpublish', 'end')]
    const days = groupEvents(boundaries, 'UTC')
    expect(days.get('2026-12-31')?.[0]?.boundary).toBe('start')
    expect(days.get('2027-01-02')?.[0]).toMatchObject({ type: 'unpublish', boundary: 'end' })
  })
})
