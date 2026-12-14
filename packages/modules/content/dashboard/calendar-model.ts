import type { DashboardCalendarEvent } from 'aonida/contracts/dashboard'
import { zonedLocalTimeToIso } from 'aonida/dashboard/workspace/time/zoned-time.js'

export type CalendarView = 'month' | 'week' | 'agenda'
export type CalendarRange = { readonly from: string; readonly to: string }

export function todayKey(timeZone: string) { return dateKey(new Date(), timeZone) }
export function nextDayBoundary(timeZone: string) { return Date.parse(zonedBoundary(dateAdd(todayKey(timeZone), 1), timeZone)) }

export function dateAdd(value: string, days: number) {
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day! + days))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

export function shiftDate(value: string, view: CalendarView, direction: -1 | 1) {
  if (view === 'week') return dateAdd(value, direction * 7)
  if (view === 'agenda') return dateAdd(value, direction * 30)
  const [year, month] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1 + direction, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`
}

export function calendarDays(value: string, view: CalendarView) {
  if (view === 'agenda') return Array.from({ length: 30 }, (_, index) => dateAdd(value, index))
  const [year, month, day] = value.split('-').map(Number)
  const weekday = new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay()
  const mondayOffset = (weekday + 6) % 7
  if (view === 'week') return Array.from({ length: 7 }, (_, index) => dateAdd(value, index - mondayOffset))
  const firstWeekday = new Date(Date.UTC(year!, month! - 1, 1)).getUTCDay()
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`
  const start = dateAdd(monthStart, -((firstWeekday + 6) % 7))
  const daysInMonth = new Date(Date.UTC(year!, month!, 0)).getUTCDate()
  const count = Math.ceil((daysInMonth + ((firstWeekday + 6) % 7)) / 7) * 7
  return Array.from({ length: count }, (_, index) => dateAdd(start, index))
}

export function rangeFor(value: string, view: CalendarView, timeZone: string): CalendarRange {
  const days = calendarDays(value, view)
  return { from: zonedBoundary(days[0]!, timeZone), to: zonedBoundary(dateAdd(days.at(-1)!, 1), timeZone) }
}

export function groupEvents(events: readonly DashboardCalendarEvent[], timeZone: string) {
  const grouped = new Map<string, DashboardCalendarEvent[]>()
  const seen = new Set<string>()
  for (const event of events) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    const day = dateKey(new Date(event.at), timeZone)
    const list = grouped.get(day) ?? []
    list.push(event)
    grouped.set(day, list)
  }
  return grouped
}

export function calendarEventSlice(events: readonly DashboardCalendarEvent[], limit: number, expanded: boolean) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Calendar event limit must be a positive integer.')
  return { visible: expanded ? events : events.slice(0, limit), hiddenCount: Math.max(0, events.length - limit), canExpand: events.length > limit }
}

export function formatEventTime(value: string, language: string, timeZone: string, fullDate = false) {
  return new Intl.DateTimeFormat(language, fullDate
    ? { timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }
    : { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(value))
}

export function formatEventClock(value: string, language: string, timeZone: string) {
  return new Intl.DateTimeFormat(language, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(value))
}

function dateKey(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)!.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

function zonedBoundary(day: string, timeZone: string) {
  new Intl.DateTimeFormat('en', { timeZone }).format(new Date())
  for (let minute = 0; minute <= 2880; minute++) {
    const localDate = dateAdd(day, Math.floor(minute / 1440))
    const localMinute = minute % 1440
    const hour = String(Math.floor(localMinute / 60)).padStart(2, '0')
    const min = String(localMinute % 60).padStart(2, '0')
    try { return zonedLocalTimeToIso(`${localDate}T${hour}:${min}`, timeZone) }
    catch { /* A DST gap or skipped local date: continue at the next wall-clock minute. */ }
  }
  throw new RangeError(`No local boundary exists near ${day} in ${timeZone}.`)
}
