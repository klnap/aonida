import type { StoredPublicationSchedule } from './persistence.js'

type Window = Pick<StoredPublicationSchedule, 'action' | 'startsAt' | 'endsAt' | 'status'>

// Use half-open windows so consecutive campaigns never overlap at their boundary.
export function scheduledAction(window: Window, at: number) {
  if (window.status !== 'scheduled' && window.status !== 'active') return
  if (Date.parse(window.startsAt) > at) return
  if (window.endsAt && Date.parse(window.endsAt) <= at) return
  return window.action
}
