export function zonedLocalTimeToIso(local: string, timeZone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw new RangeError('Choose a valid local date and time.')
  const wallTime = Date.parse(`${local}:00Z`)
  if (!Number.isFinite(wallTime)) throw new RangeError('Choose a valid local date and time.')
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  const candidates = new Set<number>()
  for (let hours = -36; hours <= 36; hours += 6) {
    const probe = wallTime + hours * 60 * 60_000
    const parts = formatter.formatToParts(new Date(probe))
    const get = (name: Intl.DateTimeFormatPartTypes) => Number(parts.find(item => item.type === name)?.value)
    const represented = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
    const offset = represented - Math.floor(probe / 1000) * 1000
    const candidate = wallTime - offset
    const actual = formatter.formatToParts(new Date(candidate))
    const field = (name: Intl.DateTimeFormatPartTypes) => actual.find(item => item.type === name)?.value
    if (`${field('year')}-${field('month')}-${field('day')}T${field('hour')}:${field('minute')}` === local) candidates.add(candidate)
  }
  if (!candidates.size) throw new RangeError('This local time does not exist in the selected time zone.')
  return new Date(Math.min(...candidates)).toISOString()
}
