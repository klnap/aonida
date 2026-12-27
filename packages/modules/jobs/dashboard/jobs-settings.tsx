import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { InjectionZone } from 'aonida/dashboard/extensions/injection-zone.js'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Button, Input, Select, Textarea, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Alert, AlertDescription, AlertTitle, StatusBadge, Drawer } from 'aonida/ui'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardJobExecution as JobExecution, DashboardJobSchedule as JobSchedule } from 'aonida/contracts/dashboard'

const jobsKey = ['dashboard', 'jobs'] as const
const schedulesKey = ['dashboard', 'job-schedules'] as const

export function JobsSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const [page, setPage] = useState(1)
  const jobs = useQuery({ queryKey: [...jobsKey, 'page', page], queryFn: ({ signal }) => client.listJobs({ pagination: { page, limit: 50 } }, signal) })
  const info = jobs.data?.pagination
  const [selectedId, setSelectedId] = useState<string>()
  const detail = useQuery({ queryKey: [...jobsKey, selectedId], queryFn: ({ signal }) => client.getJob(selectedId!, signal), enabled: !!selectedId, refetchInterval: selectedId ? 2000 : false })
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  async function act(job: JobExecution, action: 'cancel' | 'retry') {
    const accepted = await prompt(translate => ({
      title: translate(`settings.jobs.${action}Title`),
      description: translate(`settings.jobs.${action}Description`, { name: job.name }),
      confirmText: translate(`settings.jobs.${action}`), cancelText: translate('common.cancel'),
      ...(action === 'cancel' ? { variant: 'danger' as const } : {}),
    }))
    if (!accepted) return
    setBusy(job.id); setError(undefined)
    try {
      const result = action === 'cancel' ? await client.cancelJob(job.id) : await client.retryJob(job.id)
      if (!result.changed) setError(t('settings.jobs.unchanged'))
    } catch (cause) {
      setError(cause instanceof DashboardRequestError && cause.outcome === 'unknown'
        ? t('settings.jobs.unknown') : t('settings.jobs.actionFailed'))
    }
    finally {
      setBusy(undefined)
      void queryClient.invalidateQueries({ queryKey: jobsKey })
    }
  }
  return <Page><InjectionZone name="settings.before" context={{ view: 'jobs' }} /><Page.Header><div className="min-w-0"><Page.Title>{t('settings.jobs.title')}</Page.Title><Page.Description>{t('settings.jobs.description')}</Page.Description></div></Page.Header><Page.Main>
    {error && <Alert variant="destructive"><AlertTitle>{t('settings.jobs.title')}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Section><Section.Header><div><h2 className="font-medium text-ui-fg-base">{t('settings.jobs.history')}</h2><p className="mt-1 text-sm text-ui-fg-subtle">{t('settings.jobs.historyDescription')}</p></div></Section.Header><Section.Body>
      {jobs.isLoading ? <p role="status">{t('common.status.loading')}</p> : jobs.isError ? <p role="alert">{t('settings.jobs.loadFailed')}</p> : !jobs.data?.results.length ? <p>{t('settings.jobs.empty')}</p> : <Table><TableHeader><TableRow><TableHead>{t('settings.jobs.name')}</TableHead><TableHead>{t('settings.jobs.status')}</TableHead><TableHead>{t('settings.jobs.scheduled')}</TableHead><TableHead>{t('settings.jobs.progress')}</TableHead><TableHead>{t('settings.jobs.attempts')}</TableHead><TableHead>{t('settings.jobs.duration')}</TableHead><TableHead>{t('settings.jobs.actions')}</TableHead></TableRow></TableHeader><TableBody>
        {jobs.data.results.map((job: JobExecution) => <TableRow key={job.id}><TableCell><button type="button" className="font-medium text-ui-button-inverted underline-offset-4 hover:underline" onClick={() => setSelectedId(job.id)}>{job.name}<span className="sr-only"> — {t('settings.jobs.details')}</span></button>{job.error && <p className="max-w-xs truncate text-xs text-ui-tag-red-text">{job.error.message}</p>}</TableCell><TableCell><StatusBadge color={job.status === 'failed' ? 'red' : job.status === 'succeeded' ? 'green' : job.status === 'running' ? 'blue' : job.status === 'queued' ? 'orange' : 'grey'}>{t(`settings.jobs.statuses.${job.status}`)}</StatusBadge></TableCell><TableCell>{formatDate(job.scheduledAt)}</TableCell><TableCell>{job.progress?.phase ?? (job.progress?.percent === undefined ? '—' : `${job.progress.percent}%`)}{job.progress?.percent !== undefined && <progress className="ms-2 w-20 align-middle" max={100} value={job.progress.percent} aria-label={`${job.progress.percent}%`} />}</TableCell><TableCell>{job.attempts}</TableCell><TableCell>{duration(job.startedAt, job.completedAt)}</TableCell><TableCell className="space-x-2">{job.status === 'failed' && job.retryAvailable === true && <Button type="button" size="sm" variant="secondary" loading={busy === job.id} onClick={() => void act(job, 'retry')}>{t('settings.jobs.retry')}</Button>}{['queued', 'running'].includes(job.status) && <Button type="button" size="sm" variant="secondary" loading={busy === job.id} onClick={() => void act(job, 'cancel')}>{t('settings.jobs.cancel')}</Button>}</TableCell></TableRow>)}
      </TableBody></Table>}
      {info && info.mode === 'page' && (info.nav.has.prev || info.nav.has.next) && <div className="flex gap-2">
        <Button type="button" variant="secondary" disabled={!info.nav.has.prev} onClick={() => setPage(page - 1)}>{t('common.actions.previous')}</Button>
        <Button type="button" variant="secondary" disabled={!info.nav.has.next} onClick={() => setPage(page + 1)}>{t('common.actions.next')}</Button>
      </div>}
    </Section.Body></Section>
    <Drawer.Root open={!!selectedId} onOpenChange={open => { if (!open) setSelectedId(undefined) }}>
      <Drawer.Content><Drawer.Header><div><Drawer.Title>{detail.data?.name ?? t('settings.jobs.details')}</Drawer.Title><Drawer.Description>{selectedId}</Drawer.Description></div></Drawer.Header><Drawer.Body>
        {detail.isLoading ? <p role="status">{t('common.status.loading')}</p> : detail.isError ? <p role="alert">{detail.error.message}</p> : detail.data && <div className="grid gap-6">
          <dl className="grid gap-3 text-sm sm:grid-cols-2"><div><dt className="text-ui-fg-subtle">{t('settings.jobs.status')}</dt><dd>{t(`settings.jobs.statuses.${detail.data.status}`)}</dd></div><div><dt className="text-ui-fg-subtle">{t('settings.jobs.scheduled')}</dt><dd>{formatDate(detail.data.scheduledAt)}</dd></div><div><dt className="text-ui-fg-subtle">{t('settings.jobs.attempts')}</dt><dd>{detail.data.attempts}</dd></div><div><dt className="text-ui-fg-subtle">{t('settings.jobs.duration')}</dt><dd>{duration(detail.data.startedAt, detail.data.completedAt)}</dd></div></dl>
          {detail.data.progress && <section><h3 className="font-medium">{t('settings.jobs.progress')}</h3><pre className="mt-2 overflow-auto rounded-md bg-ui-bg-subtle p-3 text-xs">{JSON.stringify(detail.data.progress, null, 2)}</pre></section>}
          <section><h3 className="font-medium">{t('settings.jobs.attemptHistory')}</h3>{!detail.data.attemptHistory?.length ? <p className="mt-2 text-sm text-ui-fg-subtle">{t('settings.jobs.noAttempts')}</p> : <ol className="mt-2 grid gap-3">{detail.data.attemptHistory.map(attempt => <li key={attempt.attempt} className="rounded-md border border-ui-border-base p-3 text-sm"><div className="flex justify-between gap-3"><span>#{attempt.attempt} · {attempt.status}</span><span>{formatDate(attempt.startedAt)}</span></div>{attempt.finishedAt && <p className="mt-1 text-ui-fg-subtle">{duration(attempt.startedAt, attempt.finishedAt)}</p>}{attempt.error && <p className="mt-2 text-ui-tag-red-text">{attempt.error.code}: {attempt.error.message}</p>}</li>)}</ol>}</section>
          {detail.data.error && <section><h3 className="font-medium">{t('settings.jobs.actionFailed')}</h3><p className="mt-1 text-sm text-ui-tag-red-text">{detail.data.error.code}: {detail.data.error.message}</p></section>}
          {detail.data.result !== undefined && <section><h3 className="font-medium">{t('settings.jobs.result')}</h3><pre className="mt-2 overflow-auto rounded-md bg-ui-bg-subtle p-3 text-xs">{JSON.stringify(detail.data.result, null, 2)}</pre></section>}
        </div>}
      </Drawer.Body></Drawer.Content>
    </Drawer.Root>
  </Page.Main><InjectionZone name="settings.after" context={{ view: 'jobs' }} /></Page>
}

export function SchedulesSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const bootstrap = useBootstrap()
  const definitions = bootstrap.data?.jobs ?? []
  const configurable = definitions.filter(job => job.adminInput)
  const query = useQuery({ queryKey: schedulesKey, queryFn: ({ signal }) => client.listSchedules(signal), refetchInterval: 10000 })
  const formDefaults: { recurrence: 'interval' | 'calendar' } = { recurrence: 'interval' }
  const form = useAppForm({ defaultValues: { name: configurable[0]?.name ?? '', input: '{}', everyMs: '3600000', cron: '0 9 * * 1-5', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', ...formDefaults } })
  const recurrenceField = useField({ form, name: 'recurrence' })
  const recurrence = recurrenceField.state.value
  const nameField = useField({ form, name: 'name' })
  const name = nameField.state.value
  const inputField = useField({ form, name: 'input' })
  const input = inputField.state.value
  const everyMsField = useField({ form, name: 'everyMs' })
  const everyMs = everyMsField.state.value
  const cronField = useField({ form, name: 'cron' })
  const cron = cronField.state.value
  const timeZoneField = useField({ form, name: 'timeZone' })
  const timeZone = timeZoneField.state.value
  useEffect(() => { if (bootstrap.data?.project.defaultSchedulingTimeZone) timeZoneField.handleChange(bootstrap.data.project.defaultSchedulingTimeZone) }, [bootstrap.data?.project.defaultSchedulingTimeZone])
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  async function create(event: FormEvent) {
    event.preventDefault(); setError(undefined); setBusy('create')
    try {
      const parsed: unknown = JSON.parse(input)
      await client.createJobSchedule({ name, input: parsed, ...(recurrence === 'interval' ? { everyMs: Number(everyMs) } : { cron }), timeZone })
      await queryClient.invalidateQueries({ queryKey: schedulesKey })
    } catch { setError(t('settings.schedules.createFailed')) }
    finally { setBusy(undefined) }
  }
  async function change(schedule: JobSchedule, action: 'toggle' | 'cancel' | 'update', next?: { everyMs?: number; cron?: string; timeZone?: string }) {
    if (action === 'cancel') {
      const accepted = await prompt(translate => ({ title: translate('settings.schedules.cancelTitle'), description: translate('settings.schedules.cancelDescription', { name: schedule.name }), confirmText: translate('settings.schedules.cancel'), cancelText: translate('common.cancel'), variant: 'danger' }))
      if (!accepted) return
    }
    setBusy(schedule.id); setError(undefined)
    try {
      if (action === 'toggle') await client.setJobScheduleActive(schedule.id, !schedule.active)
      if (action === 'cancel') await client.cancelJobSchedule(schedule.id)
      if (action === 'update') await client.updateJobSchedule(schedule.id, next ?? {})
      await queryClient.invalidateQueries({ queryKey: schedulesKey })
    } catch { setError(t('settings.schedules.actionFailed')) }
    finally { setBusy(undefined) }
  }
  return <Page><InjectionZone name="settings.before" context={{ view: 'jobs' }} /><Page.Header><div className="min-w-0"><Page.Title>{t('settings.schedules.title')}</Page.Title><Page.Description>{t('settings.schedules.description')}</Page.Description></div></Page.Header><Page.Main>
    {error && <Alert variant="destructive"><AlertTitle>{t('settings.jobs.title')}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {configurable.length > 0 && <Section><Section.Header><h2 className="font-medium text-ui-fg-base">{t('settings.schedules.create')}</h2></Section.Header><Section.Body><form className="grid max-w-3xl gap-4" onSubmit={event => void create(event)}>
      <label className="grid gap-1 text-sm">{t('settings.schedules.job')}<Select value={name} onValueChange={value => nameField.handleChange(value ?? '')}><Select.Trigger aria-label={t('settings.schedules.job')}><Select.Value /></Select.Trigger><Select.Content>{configurable.map(job => <Select.Item key={job.name} value={job.name}>{job.name}</Select.Item>)}</Select.Content></Select></label>
      <label className="grid gap-1 text-sm">{t('settings.schedules.input')}<Textarea value={input} onChange={event => inputField.handleChange(event.target.value)} aria-describedby="job-input-help" /><span id="job-input-help" className="text-xs text-ui-fg-subtle">{t('settings.schedules.inputHelp')}</span></label>
      <label className="grid gap-1 text-sm">{t('settings.schedules.recurrence')}<Select value={recurrence} onValueChange={value => recurrenceField.handleChange(value as 'interval' | 'calendar')}><Select.Trigger aria-label={t('settings.schedules.recurrence')}><Select.Value /></Select.Trigger><Select.Content><Select.Item value="interval">{t('settings.schedules.interval')}</Select.Item><Select.Item value="calendar">{t('settings.schedules.calendar')}</Select.Item></Select.Content></Select></label>
      <div className="grid gap-4 sm:grid-cols-2"><label className="grid gap-1 text-sm">{recurrence === 'interval' ? t('settings.schedules.interval') : t('settings.schedules.calendar')}<Input type={recurrence === 'interval' ? 'number' : 'text'} min={recurrence === 'interval' ? 1000 : undefined} max={recurrence === 'interval' ? 31536000000 : undefined} value={recurrence === 'interval' ? everyMs : cron} onChange={event => recurrence === 'interval' ? everyMsField.handleChange(event.target.value) : cronField.handleChange(event.target.value)} required /></label><label className="grid gap-1 text-sm">{t('settings.schedules.timeZone')}<TimeZoneSelect value={timeZone} label={t('settings.schedules.timeZone')} onChange={timeZoneField.handleChange} /></label></div>
      <div><Button type="submit" loading={busy === 'create'}>{t('settings.schedules.create')}</Button></div>
    </form></Section.Body></Section>}
    <Section><Section.Header><div><h2 className="font-medium text-ui-fg-base">{t('settings.schedules.registered')}</h2><p className="mt-1 text-sm text-ui-fg-subtle">{t('settings.schedules.policy')}</p></div></Section.Header><Section.Body>
      {query.isLoading ? <p role="status">{t('common.status.loading')}</p> : query.isError ? <p role="alert">{query.error.message}</p> : !query.data?.length ? <p>{t('settings.schedules.empty')}</p> : <Table><TableHeader><TableRow><TableHead>{t('settings.schedules.job')}</TableHead><TableHead>{t('settings.schedules.recurrence')}</TableHead><TableHead>{t('settings.schedules.timeZone')}</TableHead><TableHead>{t('settings.schedules.next')}</TableHead><TableHead>{t('settings.schedules.last')}</TableHead><TableHead>{t('settings.schedules.status')}</TableHead><TableHead>{t('settings.jobs.actions')}</TableHead></TableRow></TableHeader><TableBody>{query.data.map(schedule => <TableRow key={schedule.id}><TableCell>{schedule.name}</TableCell><TableCell><ScheduleEditor schedule={schedule} disabled={busy === schedule.id} onSave={value => void change(schedule, 'update', value)} /></TableCell><TableCell>{schedule.timeZone}</TableCell><TableCell>{formatDate(schedule.nextRunAt)}</TableCell><TableCell>{schedule.lastRunAt ? formatDate(schedule.lastRunAt) : '—'}</TableCell><TableCell><StatusBadge>{schedule.active ? t('settings.schedules.active') : t('settings.schedules.inactive')}</StatusBadge></TableCell><TableCell className="space-x-2"><Button type="button" size="sm" variant="secondary" loading={busy === schedule.id} onClick={() => void change(schedule, 'toggle')}>{schedule.active ? t('settings.schedules.disable') : t('settings.schedules.activate')}</Button><Button type="button" size="sm" variant="destructive" loading={busy === schedule.id} onClick={() => void change(schedule, 'cancel')}>{t('settings.schedules.cancel')}</Button></TableCell></TableRow>)}</TableBody></Table>}
    </Section.Body></Section>
  </Page.Main><InjectionZone name="settings.after" context={{ view: 'jobs' }} /></Page>
}

function ScheduleEditor({ schedule, disabled, onSave }: { schedule: JobSchedule; disabled: boolean; onSave(value: { everyMs?: number; cron?: string; timeZone?: string }): void }) {
  const { t } = useTranslation('dashboard')
  const form = useAppForm({ defaultValues: {
    value: schedule.recurrence.kind === 'interval' ? String(schedule.recurrence.everyMs) : schedule.recurrence.cron,
    timeZone: schedule.timeZone,
  } })
  const valueField = useField({ form, name: 'value' })
  const zoneField = useField({ form, name: 'timeZone' })
  const value = valueField.state.value
  const timeZone = zoneField.state.value
  const unchanged = value === (schedule.recurrence.kind === 'interval' ? String(schedule.recurrence.everyMs) : schedule.recurrence.cron) && timeZone === schedule.timeZone
  return <div className="flex items-center gap-2"><Input className="w-36" aria-label={t('settings.schedules.intervalFor', { job: schedule.name })} type={schedule.recurrence.kind === 'interval' ? 'number' : 'text'} min={schedule.recurrence.kind === 'interval' ? 1000 : undefined} max={schedule.recurrence.kind === 'interval' ? 31536000000 : undefined} value={value} onChange={event => valueField.handleChange(event.target.value)} /><TimeZoneSelect value={timeZone} label={`${t('settings.schedules.timeZone')}: ${schedule.name}`} onChange={zoneField.handleChange} compact /><Button type="button" size="sm" variant="secondary" disabled={disabled || unchanged} onClick={() => onSave({ ...(schedule.recurrence.kind === 'interval' ? { everyMs: Number(value) } : { cron: value }), timeZone })}>{t('settings.schedules.update')}</Button></div>
}

function TimeZoneSelect({ value, label, onChange, compact = false }: { value: string; label: string; onChange(value: string): void; compact?: boolean }) {
  const zones = useMemo(() => {
    const supportedValuesOf = (Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf
    const supported = supportedValuesOf?.('timeZone') ?? ['UTC']
    return [...new Set([value, ...supported])].sort((a, b) => a === value ? -1 : b === value ? 1 : a.localeCompare(b))
  }, [value])
  return <Select value={value} onValueChange={zone => { if (zone) onChange(zone) }}>
    <Select.Trigger aria-label={label} className={compact ? 'w-40' : undefined}><Select.Value /></Select.Trigger>
    <Select.Content className="max-h-(--available-height) overflow-y-auto">{zones.map(zone => <Select.Item key={zone} value={zone}>{zone}</Select.Item>)}</Select.Content>
  </Select>
}

function formatDate(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString() }
function duration(startedAt?: string, completedAt?: string): string {
  if (!startedAt) return '—'
  const end = completedAt ? new Date(completedAt).getTime() : Date.now()
  const ms = Math.max(0, end - new Date(startedAt).getTime())
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
