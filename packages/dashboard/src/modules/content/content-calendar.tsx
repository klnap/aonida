import type { DashboardCalendarEvent } from '@aonida/backend/dashboard-contract'
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Button } from '../../components/ui/button.js'
import { Select } from '../../components/ui/select.js'
import { Drawer } from '../../components/ui/drawer.js'
import { Page, Section } from '../../layouts/page.js'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { dashboardPagePath } from '../../core/navigation/dashboard-routes.js'
import { zonedLocalTimeToIso } from '../../core/time/zoned-time.js'
import { workspacePreferenceScope } from '../../core/workspace/workspace-preferences.js'

type View = 'month' | 'week' | 'agenda'
type Filters = { model: string; locale: string; type: string; status: string }
const queryBase = ['dashboard', 'editorial-calendar'] as const
type CalendarPreferences = { view: View; filters: Filters; displayZone?: string | undefined }
const emptyFilters: Filters = { model: '', locale: '', type: '', status: '' }
const views: readonly View[] = ['month', 'week', 'agenda']
function readPreferences(key: string | undefined): CalendarPreferences {
  if (!key) return { view: 'month', filters: emptyFilters }
  try {
    const value = JSON.parse(localStorage.getItem(`${key}:content-calendar:v1`) ?? 'null')
    return { view: views.find(item => item === value?.view) ?? 'month', filters: {
      model: bounded(value?.filters?.model), locale: bounded(value?.filters?.locale),
      type: ['publish', 'unpublish', 'release'].includes(value?.filters?.type) ? value.filters.type : '',
      status: bounded(value?.filters?.status),
    }, ...(validTimeZone(value?.displayZone) ? { displayZone: value.displayZone } : {}) }
  } catch { return { view: 'month', filters: emptyFilters } }
}
function bounded(value: unknown) { return typeof value === 'string' && value.length <= 128 ? value : '' }
function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100) return false
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}

export function ContentCalendar() {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const bootstrap = useBootstrap()
  const queryClient = useQueryClient()
  const preferenceScope = workspacePreferenceScope(client.recoveryEndpoint, bootstrap.data?.workspaceIdentity)
  const preferenceKey = preferenceScope ? `${preferenceScope}:content-calendar:v1` : undefined
  const [preferenceState, setPreferenceState] = useState(() => ({ key: preferenceKey, value: readPreferences(preferenceKey) }))
  const preferences = preferenceState.key === preferenceKey ? preferenceState.value : readPreferences(preferenceKey)
  const view = preferences.view
  const filters = preferences.filters
  const [selectedDate, setSelectedDate] = useState<string>()
  const [selectedEvent, setSelectedEvent] = useState<DashboardCalendarEvent>()
  const [expandedDays, setExpandedDays] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string>()
  const projectTimeZone = bootstrap.data?.project.defaultSchedulingTimeZone ?? 'UTC'
  const timeZone = preferences.displayZone ?? projectTimeZone
  const language = i18n.resolvedLanguage ?? i18n.language ?? 'en'
  const date = selectedDate ?? todayKey(timeZone)
  const range = useMemo(() => rangeFor(date, view, timeZone), [date, view, timeZone])
  const query = useQuery<{ events: readonly DashboardCalendarEvent[] }>({
    queryKey: [...queryBase, range.from, range.to, timeZone, filters],
    enabled: Boolean(bootstrap.data) && preferenceState.key === preferenceKey,
    refetchInterval: current => {
      const currentEvents = current.state.data?.events ?? []
      const now = Date.now()
      const nearExecution = currentEvents.some(event => {
        const remaining = Date.parse(event.at) - now
        return remaining >= -60_000 && remaining <= 120_000 || ['publishing', 'unpublishing', 'executing', 'modifying'].includes(event.status)
      })
      return nearExecution ? 20_000 : false
    },
    queryFn: ({ signal }) => client.listEditorialCalendar({ from: range.from, to: range.to,
      ...(filters.model ? { model: filters.model } : {}), ...(filters.locale ? { locale: filters.locale } : {}),
      ...(filters.type ? { type: filters.type as DashboardCalendarEvent['type'] } : {}),
      ...(filters.status ? { status: filters.status as DashboardCalendarEvent['status'] } : {}) }, signal),
  })
  useEffect(() => {
    if (preferenceState.key !== preferenceKey) setPreferenceState({ key: preferenceKey, value: readPreferences(preferenceKey) })
  }, [preferenceKey, preferenceState.key])
  useEffect(() => {
    if (!preferenceKey || preferenceState.key !== preferenceKey) return
    try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)) } catch { /* Keep the active preference in memory. */ }
  }, [preferenceKey, preferenceState.key, preferences])
  const events = query.data?.events ?? []
  const days = useMemo(() => groupEvents(events, timeZone), [events, timeZone])
  const dates = useMemo(() => calendarDays(date, view), [date, view])
  const models = [...new Set([...events.flatMap(event => event.models), filters.model].filter(Boolean))].sort()
  const locales = [...new Set([...events.flatMap(event => event.locales), filters.locale].filter(Boolean))].sort()
  const statuses = [...new Set([...events.map(event => event.status), filters.status].filter(Boolean))].sort()
  const zones = typeof Intl.supportedValuesOf === 'function' ? [...new Set([timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort() : [timeZone, 'UTC']

  function movePeriod(direction: -1 | 1) {
    setSelectedDate(shiftDate(date, view === 'month' ? 'month' : view === 'week' ? 'week' : 'agenda', direction))
    setExpandedDays(new Set())
  }
  function updatePreferences(next: Partial<CalendarPreferences>) {
    setPreferenceState({ key: preferenceKey, value: { ...preferences, ...next } })
  }
  function setFilter(key: keyof Filters, value: string | null) { updatePreferences({ filters: { ...filters, [key]: value ?? '' } }) }
  async function scheduleAction(event: DashboardCalendarEvent, action: 'cancel' | 'retry') {
    if (!event.scheduleId || event.version === undefined) return
    setError(undefined)
    try {
      if (action === 'cancel') await client.cancelPublicationSchedule(event.scheduleId, event.version)
      else await client.retryPublicationSchedule(event.scheduleId, event.version)
      await queryClient.invalidateQueries({ queryKey: queryBase })
      setSelectedEvent(undefined)
    } catch { setError(t('calendar.actionFailed')) }
  }

  return <Page>
    <Page.Header title={t('calendar.title')} subtitle={t('calendar.subtitle')} />
    <Page.Body>
      <div className="grid gap-4">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <Section>
        <Section.Body className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1" aria-label={t('calendar.periodNavigation')}>
              <Button variant="outline" size="icon-sm" aria-label={t('calendar.previous')} onClick={() => movePeriod(-1)}>‹</Button>
              <Button variant="outline" size="sm" onClick={() => { setSelectedDate(todayKey(timeZone)); setExpandedDays(new Set()) }}>{t('calendar.today')}</Button>
              <Button variant="outline" size="icon-sm" aria-label={t('calendar.next')} onClick={() => movePeriod(1)}>›</Button>
              <h2 className="ml-2 font-medium" aria-live="polite">{periodLabel(date, view, language)}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="calendar-date">{t('calendar.selectDate')}</label>
              <input id="calendar-date" type="date" value={date} onChange={event => { if (event.target.value) setSelectedDate(event.target.value) }} className="h-9 rounded-md border border-input bg-background px-2 text-sm" />
              <label className="sr-only" htmlFor="calendar-view">{t('calendar.view')}</label>
              <Select value={view} onValueChange={value => value && updatePreferences({ view: value as View })}><Select.Trigger id="calendar-view" className="w-32"><Select.Value /></Select.Trigger><Select.Content>
                <Select.Item value="month">{t('calendar.month')}</Select.Item><Select.Item value="week">{t('calendar.week')}</Select.Item><Select.Item value="agenda">{t('calendar.agenda')}</Select.Item>
              </Select.Content></Select>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <Filter label={t('calendar.model')} value={filters.model} options={models} all={t('calendar.allModels')} onChange={value => setFilter('model', value)} />
            <Filter label={t('calendar.locale')} value={filters.locale} options={locales} all={t('calendar.allLocales')} onChange={value => setFilter('locale', value)} />
            <Filter label={t('calendar.eventType')} value={filters.type} options={['publish', 'unpublish', 'release']} all={t('calendar.allTypes')} onChange={value => setFilter('type', value)} labelFor={value => eventTypeLabel(value, t)} />
            <Filter label={t('calendar.status')} value={filters.status} options={statuses} all={t('calendar.allStatuses')} onChange={value => setFilter('status', value)} labelFor={value => statusLabel(value, t)} />
            <label className="grid gap-1 text-xs text-muted-foreground">{t('calendar.displayTimeZone')}<select value={timeZone} onChange={event => updatePreferences({ displayZone: event.target.value === projectTimeZone ? undefined : event.target.value })} className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground">{zones.map(zone => <option key={zone}>{zone}</option>)}</select></label>
          </div>
          <p className="text-xs text-muted-foreground">{t('calendar.timeZoneNote', { project: projectTimeZone, display: timeZone })}</p>
        </Section.Body>
      </Section>
      {bootstrap.isError || query.isError ? <div role="alert" className="rounded-md border border-danger/30 p-4 text-sm text-danger">{bootstrap.error?.message ?? query.error?.message ?? t('calendar.loadFailed')}</div>
        : !bootstrap.data || query.isLoading ? <p role="status" className="py-10 text-center text-sm text-muted-foreground">{t('common.status.loading')}</p>
          : <Section><Section.Body className="p-0">
                {view !== 'agenda' && <div className="grid grid-cols-7 border-b border-border text-center text-xs font-medium text-muted-foreground">{weekdays(language).map(day => <div key={day} className="px-1 py-2">{day}</div>)}</div>}
                {view !== 'agenda' && events.length === 0 && <p className="border-b border-border px-3 py-5 text-center text-sm text-muted-foreground">{t('calendar.noEvents')}</p>}
            {view === 'agenda' ? <Agenda dates={dates} groups={days} timeZone={timeZone} language={language} selected={date} onSelect={setSelectedDate} onEvent={setSelectedEvent} t={t} /> :
              <div className="overflow-x-auto"><div className="grid min-w-[42rem] grid-cols-7 sm:min-w-0">
                {dates.map(day => <CalendarDay key={day} day={day} inPeriod={view === 'week' || day.slice(0, 7) === date.slice(0, 7)} today={day === todayKey(timeZone)} selected={day === date}
                  events={days.get(day) ?? []} expanded={expandedDays.has(day)} view={view} timeZone={timeZone} language={language} onSelect={() => setSelectedDate(day)} onExpand={() => setExpandedDays(current => { const next = new Set(current); if (next.has(day)) next.delete(day); else next.add(day); return next })} onEvent={setSelectedEvent} t={t} />)}
              </div></div>}
          </Section.Body></Section>}
      </div>
    </Page.Body>
    <Drawer.Root open={Boolean(selectedEvent)} onOpenChange={open => { if (!open) setSelectedEvent(undefined) }}>
      <Drawer.Content><Drawer.Header><div><Drawer.Title>{selectedEvent?.title}</Drawer.Title><Drawer.Description>{selectedEvent && eventTypeLabel(selectedEvent.type, t)}</Drawer.Description></div></Drawer.Header>
        <Drawer.Body>{selectedEvent && <dl className="grid gap-4 text-sm">
          <Detail label={t('calendar.scheduledExecution')} value={new Date(selectedEvent.at).toLocaleString(language, { timeZone, dateStyle: 'full', timeStyle: 'short' })} />
          <Detail label={t('calendar.projectTimeZone')} value={projectTimeZone} />
          <Detail label={t('calendar.displayTimeZone')} value={timeZone} /><Detail label={t('calendar.scheduleTimeZone')} value={selectedEvent.timeZone} />
          <Detail label={t('calendar.status')} value={statusLabel(selectedEvent.status, t)} />
          {selectedEvent.boundary && <Detail label={t('calendar.boundary')} value={t(`calendar.boundaries.${selectedEvent.boundary}`)} />}
          {selectedEvent.documentTitle && <Detail label={t('calendar.document')} value={selectedEvent.documentTitle} />}
          {selectedEvent.models.length > 0 && <Detail label={t('calendar.model')} value={selectedEvent.models.join(', ')} />}
          {selectedEvent.locales.length > 0 && <Detail label={t('calendar.locale')} value={selectedEvent.locales.join(', ')} />}
          {selectedEvent.scheduleId && <Detail label={t('calendar.scheduleId')} value={selectedEvent.scheduleId} />}
          {selectedEvent.releaseId && <Detail label={t('calendar.releaseId')} value={selectedEvent.releaseId} />}
        </dl>}</Drawer.Body>
        <Drawer.Footer className="flex flex-wrap justify-end gap-2">
          {selectedEvent?.model && selectedEvent.documentId && <a className="inline-flex h-9 items-center rounded-md border border-input px-3 text-sm hover:bg-muted" href={documentHref(selectedEvent.model, selectedEvent.documentId)}>{t('calendar.openDocument')}</a>}
          {selectedEvent?.scheduleId && <a className="inline-flex h-9 items-center rounded-md border border-input px-3 text-sm hover:bg-muted" href={`${dashboardPagePath('/settings/publication-schedules')}?scheduleId=${encodeURIComponent(selectedEvent.scheduleId)}`}>{t('calendar.openSchedule')}</a>}
          {selectedEvent?.releaseId && <a className="inline-flex h-9 items-center rounded-md border border-input px-3 text-sm hover:bg-muted" href={`${dashboardPagePath('/releases')}?releaseId=${encodeURIComponent(selectedEvent.releaseId)}`}>{t('calendar.openRelease')}</a>}
          {selectedEvent?.scheduleId && selectedEvent.status === 'scheduled' && <Button variant="outline" onClick={() => void scheduleAction(selectedEvent, 'cancel')}>{t('publishing.scheduleCancel')}</Button>}
          {selectedEvent?.scheduleId && selectedEvent.status === 'failed' && <Button variant="outline" onClick={() => void scheduleAction(selectedEvent, 'retry')}>{t('publishing.scheduleRetry')}</Button>}
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer.Root>
  </Page>
}

function Filter({ label, value, options, all, onChange, labelFor = item => item }: { label: string; value: string; options: readonly string[]; all: string; onChange(value: string | null): void; labelFor?: (value: string) => string }) {
  return <label className="grid gap-1 text-xs text-muted-foreground">{label}<select value={value} onChange={event => onChange(event.target.value || null)} className="h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground"><option value="">{all}</option>{options.map(option => <option key={option} value={option}>{labelFor(option)}</option>)}</select></label>
}

function CalendarDay({ day, inPeriod, today, selected, events, expanded, view, timeZone, language, onSelect, onExpand, onEvent, t }: {
  day: string; inPeriod: boolean; today: boolean; selected: boolean; events: readonly DashboardCalendarEvent[]; expanded: boolean; view: View; timeZone: string; language: string;
  onSelect(): void; onExpand(): void; onEvent(event: DashboardCalendarEvent): void; t: TFunction<'dashboard'>
}) {
  const limit = view === 'month' ? 3 : 6
  const shown = expanded ? events : events.slice(0, limit)
  const remainder = events.length - limit
  const eventListId = `calendar-events-${day}`
  return <div className={`min-h-24 border-b border-r border-border p-1.5 sm:min-h-32 ${!inPeriod ? 'bg-muted/30 text-muted-foreground' : ''} ${selected ? 'ring-2 ring-inset ring-primary' : ''}`}>
    <button type="button" className={`mb-1 grid size-7 place-items-center rounded-full text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${today ? 'bg-primary font-semibold text-primary-foreground' : ''}`} aria-label={t('calendar.selectDay', { date: dateLabel(day, language) })} aria-pressed={selected} onClick={onSelect}>{Number(day.slice(-2))}</button>
    <ul id={eventListId} className="grid gap-1">{shown.map(event => <li key={event.id}><EventButton event={event} timeZone={timeZone} language={language} onClick={() => onEvent(event)} t={t} compact={view === 'month'} /></li>)}</ul>
    {remainder > 0 && <button type="button" aria-expanded={expanded} aria-controls={eventListId} onClick={onExpand} className="mt-1 px-1 text-xs font-medium text-primary underline-offset-2 hover:underline">{expanded ? t('calendar.fewerEvents') : t('calendar.moreEvents', { count: remainder })}</button>}
  </div>
}

function EventButton({ event, timeZone, language, onClick, t, compact = false }: { event: DashboardCalendarEvent; timeZone: string; language: string; onClick(): void; t: TFunction<'dashboard'>; compact?: boolean }) {
  const color = event.type === 'publish' ? 'border-information-border bg-information-surface text-information' : event.type === 'unpublish' ? 'border-warning-border bg-warning-surface text-warning' : 'border-accent bg-accent text-accent-foreground'
  const marker = event.type === 'publish' ? 'PUB' : event.type === 'unpublish' ? 'UNP' : 'REL'
  return <button type="button" onClick={onClick} className={`block w-full truncate rounded border px-1.5 py-1 text-left text-xs hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${color}`} aria-label={`${eventTypeLabel(event.type, t)}: ${event.title}, ${new Date(event.at).toLocaleString(language, { timeZone, dateStyle: 'medium', timeStyle: 'short' })}, ${statusLabel(event.status, t)}`}>
    <span className="mr-1 font-semibold">{marker}</span>{compact && <span className="mr-1">{new Date(event.at).toLocaleTimeString(language, { timeZone, hour: 'numeric', minute: '2-digit' })}</span>}{event.title}<span className="ml-1 font-medium opacity-80">· {statusLabel(event.status, t)}</span>
  </button>
}

function Agenda({ dates, groups, timeZone, language, selected, onSelect, onEvent, t }: { dates: readonly string[]; groups: ReadonlyMap<string, readonly DashboardCalendarEvent[]>; timeZone: string; language: string; selected: string; onSelect(date: string): void; onEvent(event: DashboardCalendarEvent): void; t: TFunction<'dashboard'> }) {
  if (!dates.some(day => groups.get(day)?.length)) return <p className="px-3 py-5 text-center text-sm text-muted-foreground">{t('calendar.noEvents')}</p>
  return <div className="divide-y divide-border">{dates.map(day => <section key={day} className="grid gap-2 p-3 sm:grid-cols-[12rem_1fr]">
    <button type="button" className={`h-fit text-left text-sm font-medium hover:underline ${day === selected ? 'text-primary' : ''}`} aria-pressed={day === selected} onClick={() => onSelect(day)}>{dateLabel(day, language)}{day === todayKey(timeZone) && <span className="ml-2 rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">{t('calendar.today')}</span>}</button>
    <ul className="grid gap-2">{(groups.get(day) ?? []).map(event => <li key={event.id}><EventButton event={event} timeZone={timeZone} language={language} onClick={() => onEvent(event)} t={t} /></li>)}</ul>
  </section>)}</div>
}

function Detail({ label, value }: { label: string; value: string }) { return <div><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 break-words">{value}</dd></div> }
function eventTypeLabel(type: string, t: TFunction<'dashboard'>) { return t(`calendar.types.${type}`) }
function statusLabel(status: string, t: TFunction<'dashboard'>) { return t(`calendar.statuses.${status}`, { defaultValue: status }) }
function documentHref(model: string, id: string) { return `${dashboardPagePath(`/${encodeURIComponent(model)}/${encodeURIComponent(id)}`)}?stage=draft` }
function dateLabel(date: string, language = 'en') { return new Date(`${date}T12:00:00Z`).toLocaleDateString(language, { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) }
function todayKey(timeZone: string) { return dateKey(new Date(), timeZone) }
function dateKey(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)!.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

function dateAdd(value: string, days: number) {
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day! + days))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function shiftDate(value: string, amount: 'month' | 'week' | 'agenda', direction: -1 | 1) {
  if (amount === 'week') return dateAdd(value, direction * 7)
  if (amount === 'agenda') return dateAdd(value, direction * 30)
  const [year, month] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1 + direction, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}
function calendarDays(value: string, view: View) {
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
function rangeFor(value: string, view: View, timeZone: string) {
  const days = calendarDays(value, view)
  return { from: zonedBoundary(days[0]!, timeZone), to: zonedBoundary(dateAdd(days.at(-1)!, 1), timeZone) }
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

function groupEvents(events: readonly DashboardCalendarEvent[], timeZone: string) {
  const grouped = new Map<string, DashboardCalendarEvent[]>()
  for (const event of events) {
    const day = dateKey(new Date(event.at), timeZone)
    const list = grouped.get(day) ?? []
    list.push(event)
    grouped.set(day, list)
  }
  return grouped
}
function weekdays(language: string) {
  const monday = new Date(Date.UTC(2024, 0, 1, 12))
  return Array.from({ length: 7 }, (_, index) => new Date(monday.getTime() + index * 86400000).toLocaleDateString(language, { timeZone: 'UTC', weekday: 'short' }))
}
function periodLabel(value: string, view: View, language: string) {
  if (view === 'month') {
    const [year, month] = value.split('-').map(Number)
    return new Date(Date.UTC(year!, month! - 1, 15)).toLocaleDateString(language, { timeZone: 'UTC', month: 'long', year: 'numeric' })
  }
  const days = calendarDays(value, view)
  return `${dateLabel(days[0]!, language)} – ${dateLabel(days.at(-1)!, language)}`
}
