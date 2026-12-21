import { validDate, validDateTime } from './validation.js'
import { z } from 'zod'
import { OperationError } from '../errors.js'
import { json, text } from './declarations.js'
import type { TextField } from './types.js'

type Common = Pick<TextField, 'required' | 'localized' | 'label' | 'description' | 'immutable' | 'encrypted' | 'trackChanges'>
type Precision = 'year' | 'month' | 'day'
interface PartialOptions extends Common {
  precision?: readonly Precision[]
  approximate?: boolean
  uncertain?: boolean
  intervals?: boolean
  index?: boolean
}

function invalid(message: string): never { throw new OperationError('INVALID_FIELD', message) }
function flags(...values: unknown[]) {
  if (values.some(value => typeof value !== 'boolean')) invalid('Calendar switches must be booleans.')
}
const date = z.string().refine(validDate)
export function partialDate({ precision = ['year', 'month', 'day'], approximate = false, uncertain = false,
  intervals = true, ...options }: PartialOptions = {}) {
  flags(approximate, uncertain, intervals)
  if (!Array.isArray(precision) || !precision.length || new Set(precision).size !== precision.length ||
      precision.some(key => !['year', 'month', 'day'].includes(key))) invalid('Invalid partial date precision.')
  const validate = z.string().refine(value => {
    if (value.length > 23) return false
    const parts = value.split('/')
    if (parts.length > (intervals ? 2 : 1)) return false
    const dates: string[] = []
    for (const part of parts) {
      const match = /^(\d{4}(?:-(?:0[1-9]|1[0-2])(?:-\d\d)?)?)([?~%]?)$/.exec(part)
      if (!match || part.startsWith('0000')) return false
      const [, raw, qualifier] = match
      if (qualifier && ((!approximate && qualifier !== '?') || (!uncertain && qualifier !== '~'))) return false
      const kind = raw!.length === 4 ? 'year' : raw!.length === 7 ? 'month' : 'day'
      if (!precision.includes(kind) || kind === 'day' && !date.safeParse(raw).success) return false
      dates.push(raw!)
    }
    return dates.length === 1 || dates[0]! <= dates[1]!.padEnd(10, '~')
  }, 'Expected an allowed calendar precision and an ordered date or interval.')
  return text({ ...options, validate })
}

type Simple = Common & { index?: boolean }
export const year = (options: Simple = {}) => partialDate({ ...options, precision: ['year'], intervals: false })
export const month = (options: Simple = {}) => partialDate({ ...options, precision: ['month'], intervals: false })

const frequencies = ['daily', 'weekly', 'monthly', 'yearly'] as const
const instant = z.iso.datetime({ precision: 0 }).refine(validDateTime)
const recurrenceSchema = z.strictObject({
  timezone: z.string().max(128).refine(zone => {
    try { formatter(zone); return true } catch { return false }
  }).optional(),
  start: instant, frequency: z.enum(frequencies), interval: z.int().min(1).max(1000).optional(),
  count: z.int().min(1).max(1000000).optional(), until: instant.optional(),
  exceptions: z.array(instant).max(512).optional(),
}).refine(value => !value.until || !value.count && value.until >= value.start, 'Use either count or an inclusive end at or after start.')
type Recurrence = z.infer<typeof recurrenceSchema>
export function recurrence({ frequencies: allowed = frequencies, exceptions = false, ...options }:
  Common & { frequencies?: readonly Recurrence['frequency'][]; exceptions?: boolean } = {}) {
  flags(exceptions)
  if (!Array.isArray(allowed) || !allowed.length || allowed.some(key => !frequencies.includes(key)) ||
      allowed.length !== new Set(allowed).size) invalid('Invalid recurrence frequencies.')
  const supported = new Set(allowed)
  return json({ ...options, validate: recurrenceSchema.refine(rule =>
    supported.has(rule.frequency) && (exceptions || rule.exceptions === undefined), 'Unsupported recurrence or exceptions.') })
}

// Encode local components on a UTC timeline for calendar arithmetic only.
function wallTime(zone: Intl.DateTimeFormat, milliseconds: number) {
  const parts = Object.fromEntries(zone.formatToParts(milliseconds).map(part => [part.type, part.value]))
  const wall = new Date(milliseconds)
  wall.setUTCFullYear(Number(parts.year), Number(parts.month) - 1, Number(parts.day))
  wall.setUTCHours(Number(parts.hour), Number(parts.minute), Number(parts.second), 0)
  return wall.valueOf()
}

function resolveWallTime(zone: Intl.DateTimeFormat, wall: number) {
  // Probe offsets on both sides of a transition. Round-trip to exclude gaps.
  let earliest = Infinity
  for (const sample of [wall - 86400000, wall, wall + 86400000]) {
    const candidate = wall - (wallTime(zone, sample) - sample)
    if (candidate < earliest && wallTime(zone, candidate) === wall) earliest = candidate
  }
  return earliest
}

/** Bounded subset of RFC 5545. Skip impossible dates before applying COUNT, then remove EXDATEs. */
export function occurrences(input: Recurrence, limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Request 1–1000 occurrences.')
  const rule = recurrenceSchema.parse(input)
  const excluded = new Set(rule.exceptions)
  const zone = rule.timezone ? formatter(rule.timezone) : undefined
  const origin = Date.parse(rule.start)
  const start = new Date(zone ? wallTime(zone, origin) : origin)
  const output: string[] = []
  let count = 0
  for (let i = 0; output.length < limit && count < (rule.count ?? Infinity); i++) {
    if (i >= 10000) throw new RangeError('Recurrence expansion budget exceeded.')
    const step = i * (rule.interval ?? 1)
    const next = new Date(start)
    if (rule.frequency === 'monthly') next.setUTCMonth(start.getUTCMonth() + step)
    else if (rule.frequency === 'yearly') next.setUTCFullYear(start.getUTCFullYear() + step)
    else next.setUTCDate(start.getUTCDate() + step * (rule.frequency === 'weekly' ? 7 : 1))
    if (!Number.isFinite(next.valueOf()) || next.getUTCFullYear() > 9999) break
    if ((rule.frequency === 'monthly' || rule.frequency === 'yearly') && next.getUTCDate() !== start.getUTCDate()) continue
    const timestamp = i === 0 ? origin : zone ? resolveWallTime(zone, next.valueOf()) : next.valueOf()
    if (!Number.isFinite(timestamp)) continue
    const occurrence = new Date(timestamp)
    if (occurrence.getUTCFullYear() > 9999) break
    const value = occurrence.toISOString().replace('.000Z', 'Z')
    if (rule.until && value > rule.until) break
    count++
    if (!excluded.has(value)) output.push(value)
  }
  return output
}

const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const day = z.union([z.literal('closed'), z.literal('allDay'),
  z.array(z.strictObject({ start: clock, end: clock })).min(1).max(48)])
const hours = z.strictObject({
  weekly: z.partialRecord(z.enum(days), day),
  exceptions: z.record(date, day).optional(),
})
type Hours = z.infer<typeof hours>
function minutes(time: string) { return Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) }
function ranges(value: z.infer<typeof day> | undefined): [number, number][] {
  if (!value || value === 'closed') return []
  if (value === 'allDay') return [[0, 1440]]
  return value.map<[number, number]>(({ start, end }) => {
    const from = minutes(start), to = minutes(end)
    return [from, to < from ? to + 1440 : to]
  }).sort((a, b) => a[0] - b[0])
}
function calendarDay(value: Hours, key: string) {
  return value.exceptions?.[key] ?? value.weekly[days[new Date(key).getUTCDay()]!]
}
function shift(key: string, delta: number) {
  return new Date(Date.parse(key) + delta * 86400000).toISOString().slice(0, 10)
}
function validHours(value: Hours, multiple: boolean, exceptions: boolean) {
  const keys = Object.keys(value.exceptions ?? {})
  if (!exceptions && value.exceptions || keys.length > 366) return false
  function fits(current: z.infer<typeof day> | undefined, previous: z.infer<typeof day> | undefined) {
    const spans = ranges(current)
    let end = (ranges(previous).at(-1)?.[1] ?? 0) - 1440
    if (!multiple && spans.length > 1) return false
    for (const [a, b] of spans) {
      if (a < end || a === b) return false
      end = b
    }
    return true
  }
  return days.every((key, index) => fits(value.weekly[key], value.weekly[days[(index + 6) % 7]!])) &&
    keys.every(key => fits(calendarDay(value, key), calendarDay(value, shift(key, -1))) &&
      fits(calendarDay(value, shift(key, 1)), calendarDay(value, key)))
}
function formatter(timezone: string) {
  if (typeof timezone !== 'string' || !timezone || /^[+-]/.test(timezone)) invalid('Expected an IANA timezone.')
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  } catch { return invalid('Expected an IANA timezone.') }
}
export function schedule({ timezone, exceptions = false, multipleIntervals = false, ...options }:
  Common & { timezone: string; exceptions?: boolean; multipleIntervals?: boolean }) {
  formatter(timezone)
  flags(exceptions, multipleIntervals)
  return json({ ...options, validate: hours.refine(value => validHours(value, multipleIntervals, exceptions),
    'Check the number of intervals, exceptions and overnight overlaps.'),
    description: options.description ?? timezone })
}

/** Evaluate an instant in local wall time. Both folds match and nonexistent local minutes never occur. */
export function isOpenAt(input: Hours, timezone: string, instant: Date) {
  const value = hours.parse(input)
  if (!validHours(value, true, true)) throw new RangeError('Invalid schedule.')
  const parts = Object.fromEntries(formatter(timezone).formatToParts(instant).map(part => [part.type, part.value]))
  const key = [parts.year, parts.month, parts.day].join('-')
  const now = Number(parts.hour) * 60 + Number(parts.minute)
  return ranges(calendarDay(value, key)).some(([start, end]) => now >= start && now < end) ||
    ranges(calendarDay(value, shift(key, -1))).some(([, end]) => now + 1440 < end)
}
