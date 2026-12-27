import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { IconButton, Button, Select, Drawer } from 'aonida/ui'
import { TagFilterButton } from 'aonida/dashboard/components/native-tags.js'
import { RelationshipPicker } from 'aonida/dashboard/models/fields/relationship-picker.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { PublicationScheduleModal } from './publication-schedule-modal.js'
import type { DashboardPublicationSchedule, TagFilter, DashboardCalendarEvent } from 'aonida/contracts/dashboard'
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { dashboardPagePath } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { workspacePreferenceScope } from 'aonida/dashboard/workspace/workspace-preferences.js'
import { calendarDays, calendarEventSlice, formatEventClock, formatEventTime, groupEvents, nextDayBoundary, rangeFor, shiftDate, todayKey } from './calendar-model.js'
import type { CalendarView } from './calendar-model.js'

type View = CalendarView
type Filters = { model: string; locale: string; type: string; status: string; mine: boolean }
const queryBase = ['dashboard', 'editorial-calendar'] as const
const noEvents: readonly DashboardCalendarEvent[] = []
type CalendarPreferences = { view: View; filters: Filters; displayZone?: string | undefined }
const emptyFilters: Filters = { model: '', locale: '', type: '', status: '', mine: false }
const views: readonly View[] = ['month', 'week', 'agenda']
function readPreferences(key: string | undefined): CalendarPreferences {
  if (!key) return { view: 'month', filters: emptyFilters }
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    return { view: views.find(item => item === value?.view) ?? 'month', filters: {
      model: bounded(value?.filters?.model), locale: bounded(value?.filters?.locale),
      type: ['publish', 'unpublish', 'release'].includes(value?.filters?.type) ? value.filters.type : '',
      status: bounded(value?.filters?.status), mine: value?.filters?.mine === true,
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
  const ask = useDashboardPrompt()
  const [tags, setTags] = useState<TagFilter>()
  const [release, setRelease] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const selection = useAppForm({ defaultValues: { target: { model: '', id: '', locale: '' } } })
  const { state: { value: target }, handleChange: setTarget } = useField({ form: selection, name: 'target' })
  const modelsForScheduling = bootstrap.data?.models.filter(model => model.publishing && (dashboardActions(model).publish || dashboardActions(model).unpublish)) ?? []
  const model = modelsForScheduling.find(item => item.id === target.model)
  const choices = model?.localization === 'none' ? [] : model?.effectiveLocales ?? bootstrap.data?.locales ?? []
  const [modal, setModal] = useState<Omit<Parameters<typeof PublicationScheduleModal>[0], 'onClose'>>()
  const [selectedDate, setSelectedDate] = useState<string>()
  const [dayRollover, setDayRollover] = useState(0)
  const [selectedEvent, setSelectedEvent] = useState<DashboardCalendarEvent>()
  const [expandedDays, setExpandedDays] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string>()
  const projectTimeZone = bootstrap.data?.project.defaultSchedulingTimeZone ?? 'UTC'
  const timeZone = preferences.displayZone ?? projectTimeZone
  const language = i18n.resolvedLanguage ?? i18n.language ?? 'en'
  const today = useMemo(() => todayKey(timeZone), [timeZone, dayRollover])
  const date = selectedDate ?? today
  const range = useMemo(() => rangeFor(date, view, timeZone), [date, view, timeZone])
  const query = useQuery<{ events: readonly DashboardCalendarEvent[] }>({
    queryKey: [...queryBase, range.from, range.to, timeZone, filters, tags, preferenceKey],
    enabled: Boolean(bootstrap.data) && preferenceState.key === preferenceKey,
    queryFn: ({ signal }) => client.listEditorialCalendar({ from: range.from, to: range.to, mine: filters.mine, ...(tags && { tags }),
      ...(filters.model ? { model: filters.model } : {}), ...(filters.locale ? { locale: filters.locale } : {}),
      ...(filters.type ? { type: filters.type as DashboardCalendarEvent['type'] } : {}),
      ...(filters.status ? { status: filters.status as DashboardCalendarEvent['status'] } : {}) }, signal),
  })
  useEffect(() => {
    if (preferenceState.key !== preferenceKey) setPreferenceState({ key: preferenceKey, value: readPreferences(preferenceKey) })
  }, [preferenceKey, preferenceState.key])
  useEffect(() => {
    const timer = setTimeout(() => setDayRollover(value => value + 1), Math.max(1, nextDayBoundary(timeZone) - Date.now() + 50))
    return () => clearTimeout(timer)
  }, [dayRollover, timeZone])
  useEffect(() => {
    if (!preferenceKey || preferenceState.key !== preferenceKey) return
    try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)) } catch { /* Keep the active preference in memory. */ }
  }, [preferenceKey, preferenceState.key, preferences])
  const rangeEvents = query.data?.events ?? noEvents
  const releases = useMemo(() => new Map(rangeEvents.flatMap(event => event.releaseId ? [[event.releaseId, event.title] as const] : [])), [rangeEvents])
  const events = useMemo(() => release ? rangeEvents.filter(event => event.releaseId === release) : rangeEvents, [rangeEvents, release])
  const eventById = useMemo(() => new Map(events.map(event => [event.id, event])), [events])
  const drawerEvent = selectedEvent ? eventById.get(selectedEvent.id) ?? selectedEvent : undefined
  useEffect(() => {
    if (selectedEvent && query.isSuccess && !query.isFetching && query.data && !eventById.has(selectedEvent.id)) setSelectedEvent(undefined)
  }, [eventById, query.data, query.isFetching, query.isSuccess, selectedEvent])
  const days = useMemo(() => groupEvents(events, timeZone), [events, timeZone])
  const dates = useMemo(() => calendarDays(date, view), [date, view])
  const models = useMemo(() => [...new Set([...events.flatMap(event => event.models), filters.model].filter(Boolean))].sort(), [events, filters.model])
  const locales = useMemo(() => [...new Set([...events.flatMap(event => event.locales), filters.locale].filter(Boolean))].sort(), [events, filters.locale])
  const statuses = useMemo(() => [...new Set([...events.map(event => event.status), filters.status].filter(Boolean))].sort(), [events, filters.status])
  const zones = useMemo(() => typeof Intl.supportedValuesOf === 'function'
    ? [...new Set([timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort()
    : [...new Set([timeZone, 'UTC'])], [timeZone])

  function movePeriod(direction: -1 | 1) {
    setSelectedDate(shiftDate(date, view === 'month' ? 'month' : view === 'week' ? 'week' : 'agenda', direction))
    setExpandedDays(new Set())
  }
  function updatePreferences(next: Partial<CalendarPreferences>) {
    setPreferenceState({ key: preferenceKey, value: { ...preferences, ...next } })
  }
  function setFilter(key: Exclude<keyof Filters, 'mine'>, value: string | null) { updatePreferences({ filters: { ...filters, [key]: value ?? '' } }) }
  const retryAllowed = (event: DashboardCalendarEvent) => bootstrap.data?.models.some(model =>
    model.id === event.model && event.type !== 'release' && dashboardActions(model)[event.type])
  async function prepare(action: 'publish' | 'unpublish' | 'edit', event?: DashboardCalendarEvent) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      if (action === 'edit' && event?.scheduleId) {
        const existing: DashboardPublicationSchedule = await client.getPublicationSchedule(event.scheduleId)
        if (existing.version !== event.version || !['scheduled', 'active'].includes(existing.status)) throw new Error()
        setModal({ existing, model: existing.model, documentId: existing.documentId, version: existing.expectedVersion,
          action: existing.action, window: Boolean(existing.endsAt), availableLocales: existing.locales,
          publishedLocales: existing.locales, includeSharedDefault: existing.includeShared })
        setSelectedEvent(undefined)
      } else if (model && action !== 'edit' && dashboardActions(model)[action]) {
        const locale = target.locale || undefined
        const result = await client.getDocument(model.id, target.id, locale)
        if (!result.document?.version) throw new Error()
        const locales = locale ? [locale] : []
        setModal({ model: model.id, documentId: target.id, version: result.document.version, action,
          initialDate: date, initialZone: timeZone, window: false, availableLocales: locales,
          publishedLocales: locales, currentLocale: locale, includeSharedDefault: !locale })
        setCreating(false)
      }
    } catch { setError(t('calendar.actionFailed')) }
    finally { setBusy(false) }
  }
  async function scheduleAction(event: DashboardCalendarEvent, action: 'cancel' | 'retry') {
    if (!event.scheduleId || event.version === undefined || action === 'retry' && !retryAllowed(event)) return
    if (busy) return
    const title = action === 'cancel' ? t('publishing.scheduleCancel') : t('publishing.scheduleRetry')
    if (!await ask(() => ({ title, description: event.title + ' · ' + formatEventTime(event.at, language, timeZone, true),
      confirmText: title, cancelText: t('common.actions.cancel') }))) return
    setBusy(true)
    setError(undefined)
    try {
      if (action === 'cancel') await client.cancelPublicationSchedule(event.scheduleId, event.version)
      else await client.retryPublicationSchedule(event.scheduleId, event.version)
      await queryClient.invalidateQueries({ queryKey: queryBase })
      setSelectedEvent(undefined)
    } catch { setError(t('calendar.actionFailed')) }
    finally { setBusy(false) }
  }

  return <Page>
    <Page.Header><div className="min-w-0"><Page.Title>{t('calendar.title')}</Page.Title><Page.Description>{t('calendar.subtitle')}</Page.Description></div></Page.Header>
    <Page.Main>
      <div className="grid gap-4">
      {error && <p role="alert" className="text-sm text-ui-tag-red-text">{error}</p>}
      <Section>
        <Section.Body className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1" aria-label={t('calendar.periodNavigation')}>
              <IconButton type="button" variant="outline" size="small" aria-label={t('calendar.previous')} onClick={() => movePeriod(-1)}>‹</IconButton>
              <Button type="button" variant="secondary" size="sm" onClick={() => { setSelectedDate(todayKey(timeZone)); setExpandedDays(new Set()) }}>{t('calendar.today')}</Button>
              <IconButton type="button" variant="outline" size="small" aria-label={t('calendar.next')} onClick={() => movePeriod(1)}>›</IconButton>
              <h2 className="ml-2 font-medium" aria-live="polite">{periodLabel(date, view, language)}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="calendar-date">{t('calendar.selectDate')}</label>
              <input id="calendar-date" type="date" value={date} onChange={event => { if (event.target.value) setSelectedDate(event.target.value) }} className="h-9 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm" />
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
            <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('calendar.displayTimeZone')}<select value={timeZone} onChange={event => updatePreferences({ displayZone: event.target.value === projectTimeZone ? undefined : event.target.value })} className="h-9 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base">{zones.map(zone => <option key={zone}>{zone}</option>)}</select></label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Filter label={t('calendar.release')} value={release} options={[...releases.keys()]} all={t('calendar.allReleases')}
              onChange={value => setRelease(value ?? '')} labelFor={value => releases.get(value) ?? t('calendar.release')} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={filters.mine}
              onChange={event => updatePreferences({ filters: { ...filters, mine: event.target.checked } })} />{t('calendar.mine')}</label>
            <TagFilterButton value={tags} onChange={setTags} />
            {bootstrap.data?.mutationsAllowed && modelsForScheduling.length > 0 && <Button type="button" size="sm" variant="secondary"
              onClick={() => setCreating(!creating)} aria-expanded={creating}>{t('calendar.newSchedule')}</Button>}
          </div>
          {creating && <div className="flex flex-wrap items-end gap-3">
            <Filter label={t('calendar.model')} value={target.model} options={modelsForScheduling.map(item => item.id)}
              all={t('calendar.chooseModel')} onChange={value => setTarget({ model: value ?? '', id: '', locale: '' })} />
            {model && model.localization !== 'none' && <Filter label={t('calendar.locale')} value={target.locale} options={[...choices]}
              all={t('calendar.chooseLocale')} onChange={value => setTarget({ ...target, id: '', locale: value ?? '' })} />}
            {model && (model.localization === 'none' || target.locale) && <>
              <RelationshipPicker key={target.model + target.locale} client={client} model={model.id} label={t('calendar.document')}
                locale={target.locale || undefined} value={target.id || null} stage="draft"
                onChange={value => setTarget({ ...target, id: typeof value === 'string' ? value : '' })} />
              {(['publish', 'unpublish'] as const).map(action => dashboardActions(model)[action] &&
                <Button key={action} type="button" disabled={!target.id || busy} onClick={() => void prepare(action)}>{eventTypeLabel(action, t)}</Button>)}
            </>}
          </div>}
          <p className="text-xs text-ui-fg-subtle">{t('calendar.timeZoneNote', { project: projectTimeZone, display: timeZone })}</p>
        </Section.Body>
      </Section>
      {bootstrap.isError || query.isError ? <div role="alert" className="rounded-md border border-ui-tag-red-text/30 p-4 text-sm text-ui-tag-red-text">{bootstrap.error?.message ?? query.error?.message ?? t('calendar.loadFailed')}</div>
        : !bootstrap.data || query.isLoading ? <p role="status" className="py-10 text-center text-sm text-ui-fg-subtle">{t('common.status.loading')}</p>
          : <Section><Section.Body className="p-0">
                {view !== 'agenda' && <div className="grid grid-cols-7 border-b border-ui-border-base text-center text-xs font-medium text-ui-fg-subtle">{weekdays(language).map(day => <div key={day} className="px-1 py-2">{day}</div>)}</div>}
                {view !== 'agenda' && events.length === 0 && <p className="border-b border-ui-border-base px-3 py-5 text-center text-sm text-ui-fg-subtle">{t('calendar.noEvents')}</p>}
            {view === 'agenda' ? <Agenda dates={dates} groups={days} timeZone={timeZone} today={today} language={language} selected={date} onSelect={setSelectedDate} onEvent={setSelectedEvent} t={t} /> :
              <div className="overflow-x-auto"><div className="grid min-w-[42rem] grid-cols-7 sm:min-w-0">
                {dates.map(day => <CalendarDay key={day} day={day} inPeriod={view === 'week' || day.slice(0, 7) === date.slice(0, 7)} today={day === today} selected={day === date}
                  events={days.get(day) ?? []} expanded={expandedDays.has(day)} view={view} timeZone={timeZone} language={language} onSelect={() => setSelectedDate(day)} onExpand={() => setExpandedDays(current => { const next = new Set(current); if (next.has(day)) next.delete(day); else next.add(day); return next })} onEvent={setSelectedEvent} t={t} />)}
              </div></div>}
          </Section.Body></Section>}
      </div>
    </Page.Main>
    {modal && <PublicationScheduleModal {...modal} onClose={() => setModal(undefined)} />}
    <Drawer.Root open={Boolean(drawerEvent)} onOpenChange={open => { if (!open) setSelectedEvent(undefined) }}>
      <Drawer.Content><Drawer.Header><div className="min-w-0"><Drawer.Title className="break-words">{drawerEvent?.title}</Drawer.Title><Drawer.Description className="break-words">{drawerEvent && eventTypeLabel(drawerEvent.type, t)}</Drawer.Description></div></Drawer.Header>
        <Drawer.Body>{drawerEvent && <dl className="grid gap-4 text-sm">
          <Detail label={t('calendar.scheduledExecution')} value={formatEventTime(drawerEvent.at, language, timeZone, true)} />
          <Detail label={t('calendar.projectTimeZone')} value={projectTimeZone} />
          <Detail label={t('calendar.displayTimeZone')} value={timeZone} /><Detail label={t('calendar.scheduleTimeZone')} value={drawerEvent.timeZone} />
          <Detail label={t('calendar.status')} value={statusLabel(drawerEvent.status, t)} />
          {drawerEvent.boundary && <Detail label={t('calendar.boundary')} value={t(`calendar.boundaries.${drawerEvent.boundary}`)} />}
          {drawerEvent.documentTitle && <Detail label={t('calendar.document')} value={drawerEvent.documentTitle} />}
          {drawerEvent.models.length > 0 && <Detail label={t('calendar.model')} value={drawerEvent.models.join(', ')} />}
          {drawerEvent.locales.length > 0 && <Detail label={t('calendar.locale')} value={drawerEvent.locales.join(', ')} />}
          {drawerEvent.scheduleId && <Detail label={t('calendar.scheduleId')} value={drawerEvent.scheduleId} />}
          {drawerEvent.releaseId && <Detail label={t('calendar.releaseId')} value={drawerEvent.releaseId} />}
        </dl>}</Drawer.Body>
        <Drawer.Footer className="flex flex-wrap justify-end gap-2">
          {error && <span role="alert">{error}</span>}
          {bootstrap.data?.mutationsAllowed && drawerEvent?.scheduleId && ['scheduled', 'active'].includes(drawerEvent.status) &&
            retryAllowed(drawerEvent) && <Button type="button" disabled={busy} onClick={() => void prepare('edit', drawerEvent)}>{t('publishing.scheduleReschedule')}</Button>}
          {drawerEvent?.model && drawerEvent.documentId && <a className="inline-flex h-9 items-center rounded-md border border-ui-border-base px-3 text-sm hover:bg-ui-bg-subtle" href={documentHref(drawerEvent.model, drawerEvent.documentId)}>{t('calendar.openDocument')}</a>}
          {drawerEvent?.scheduleId && <a className="inline-flex h-9 items-center rounded-md border border-ui-border-base px-3 text-sm hover:bg-ui-bg-subtle" href={`${dashboardPagePath('/settings/publication-schedules')}?scheduleId=${encodeURIComponent(drawerEvent.scheduleId)}`}>{t('calendar.openSchedule')}</a>}
          {drawerEvent?.releaseId && <a className="inline-flex h-9 items-center rounded-md border border-ui-border-base px-3 text-sm hover:bg-ui-bg-subtle" href={`${dashboardPagePath('/releases')}?releaseId=${encodeURIComponent(drawerEvent.releaseId)}`}>{t('calendar.openRelease')}</a>}
          {bootstrap.data?.mutationsAllowed && drawerEvent?.scheduleId && drawerEvent.status === 'scheduled' && <Button type="button" variant="secondary" onClick={() => void scheduleAction(drawerEvent, 'cancel')}>{t('publishing.scheduleCancel')}</Button>}
          {bootstrap.data?.mutationsAllowed && drawerEvent?.scheduleId && drawerEvent.status === 'failed' && retryAllowed(drawerEvent) && <Button type="button" variant="secondary" onClick={() => void scheduleAction(drawerEvent, 'retry')}>{t('publishing.scheduleRetry')}</Button>}
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer.Root>
  </Page>
}

function Filter({ label, value, options, all, onChange, labelFor = item => item }: { label: string; value: string; options: readonly string[]; all: string; onChange(value: string | null): void; labelFor?: (value: string) => string }) {
  return <label className="grid gap-1 text-xs text-ui-fg-subtle">{label}<select value={value} onChange={event => onChange(event.target.value || null)} className="h-9 min-w-0 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base"><option value="">{all}</option>{options.map(option => <option key={option} value={option}>{labelFor(option)}</option>)}</select></label>
}

function CalendarDay({ day, inPeriod, today, selected, events, expanded, view, timeZone, language, onSelect, onExpand, onEvent, t }: {
  day: string; inPeriod: boolean; today: boolean; selected: boolean; events: readonly DashboardCalendarEvent[]; expanded: boolean; view: View; timeZone: string; language: string;
  onSelect(): void; onExpand(): void; onEvent(event: DashboardCalendarEvent): void; t: TFunction<'dashboard'>
}) {
  const limit = view === 'month' ? 3 : 6
  const { visible: shown, hiddenCount, canExpand } = calendarEventSlice(events, limit, expanded)
  const eventListId = `calendar-events-${day}`
  return <div className={`min-h-24 border-b border-r border-ui-border-base p-1.5 sm:min-h-32 ${!inPeriod ? 'bg-ui-bg-subtle/30 text-ui-fg-subtle' : ''} ${selected ? 'ring-2 ring-inset ring-ui-button-inverted' : ''}`}>
    <button type="button" className={`mb-1 grid size-7 place-items-center rounded-full text-xs hover:bg-ui-bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-border-interactive ${today ? 'bg-ui-button-inverted font-semibold text-ui-contrast-fg-primary' : ''}`} aria-label={t('calendar.selectDay', { date: dateLabel(day, language) })} aria-pressed={selected} onClick={onSelect}>{Number(day.slice(-2))}</button>
    <ul id={eventListId} className="grid gap-1">{shown.map(event => <li key={event.id}><EventButton event={event} timeZone={timeZone} language={language} onClick={() => onEvent(event)} t={t} /></li>)}</ul>
    {canExpand && <button type="button" aria-expanded={expanded} aria-controls={eventListId} onClick={onExpand} className="mt-1 px-1 text-xs font-medium text-ui-button-inverted underline-offset-2 hover:underline">{expanded ? t('calendar.fewerEvents') : t('calendar.moreEvents', { count: hiddenCount })}</button>}
  </div>
}

function EventButton({ event, timeZone, language, onClick, t }: { event: DashboardCalendarEvent; timeZone: string; language: string; onClick(): void; t: TFunction<'dashboard'> }) {
  const color = event.type === 'publish' ? 'border-ui-tag-blue-border bg-ui-tag-blue-bg text-ui-tag-blue-text' : event.type === 'unpublish' ? 'border-ui-tag-orange-border bg-ui-tag-orange-bg text-ui-tag-orange-text' : 'border-ui-bg-base-hover bg-ui-bg-base-hover text-ui-fg-base'
  const marker = event.type === 'publish' ? 'PUB' : event.type === 'unpublish' ? 'UNP' : 'REL'
  return <button type="button" onClick={onClick} className={`block w-full truncate rounded border px-1.5 py-1 text-left text-xs hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-border-interactive ${color}`} aria-label={`${eventTypeLabel(event.type, t)}: ${event.title}, ${formatEventTime(event.at, language, timeZone)}, ${statusLabel(event.status, t)}`}>
    <span className="mr-1 font-semibold">{marker}</span><time className="mr-1" dateTime={event.at}>{formatEventClock(event.at, language, timeZone)}</time>{event.title}<span className="ml-1 font-medium opacity-80">· {statusLabel(event.status, t)}</span>
  </button>
}

function Agenda({ dates, groups, timeZone, today, language, selected, onSelect, onEvent, t }: { dates: readonly string[]; groups: ReadonlyMap<string, readonly DashboardCalendarEvent[]>; timeZone: string; today: string; language: string; selected: string; onSelect(date: string): void; onEvent(event: DashboardCalendarEvent): void; t: TFunction<'dashboard'> }) {
  if (!dates.some(day => groups.get(day)?.length)) return <p className="px-3 py-5 text-center text-sm text-ui-fg-subtle">{t('calendar.noEvents')}</p>
  return <div className="divide-y divide-ui-border-base">{dates.map(day => <section key={day} className="grid gap-2 p-3 sm:grid-cols-[12rem_1fr]">
    <button type="button" className={`h-fit text-left text-sm font-medium hover:underline ${day === selected ? 'text-ui-button-inverted' : ''}`} aria-pressed={day === selected} onClick={() => onSelect(day)}>{dateLabel(day, language)}{day === today && <span className="ml-2 rounded-full bg-ui-button-inverted/10 px-2 py-0.5 text-xs text-ui-button-inverted">{t('calendar.today')}</span>}</button>
    <ul className="grid gap-2">{(groups.get(day) ?? []).map(event => <li key={event.id}><EventButton event={event} timeZone={timeZone} language={language} onClick={() => onEvent(event)} t={t} /></li>)}</ul>
  </section>)}</div>
}

function Detail({ label, value }: { label: string; value: string }) { return <div><dt className="text-ui-fg-subtle">{label}</dt><dd className="mt-1 break-words">{value}</dd></div> }
function eventTypeLabel(type: string, t: TFunction<'dashboard'>) { return t(`calendar.types.${type}`) }
function statusLabel(status: string, t: TFunction<'dashboard'>) { return t(`calendar.statuses.${status}`, { defaultValue: status }) }
function documentHref(model: string, id: string) { return `${dashboardPagePath(`/${encodeURIComponent(model)}/${encodeURIComponent(id)}`)}?stage=draft` }
function dateLabel(date: string, language = 'en') { return new Date(`${date}T12:00:00Z`).toLocaleDateString(language, { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) }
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
