import { useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Select } from '../../components/ui/select.js'
import { Textarea } from '../../components/ui/textarea.js'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table.js'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.js'
import { StatusBadge } from '../../components/status-badge.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { Page, Section } from '../../layouts/page.js'
import type { JobExecution, JobSchedule } from '@aonida/backend'

const jobsKey = ['dashboard', 'jobs'] as const
const schedulesKey = ['dashboard', 'job-schedules'] as const

export function JobsSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const jobs = useQuery({ queryKey: jobsKey, queryFn: ({ signal }) => client.listJobs({ limit: 50 }, signal), refetchInterval: 5000 })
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
    try { if (action === 'cancel') await client.cancelJob(job.id); else await client.retryJob(job.id); await queryClient.invalidateQueries({ queryKey: jobsKey }) }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(undefined) }
  }
  return <Page><Page.Header title={t('settings.jobs.title')} subtitle={t('settings.jobs.description')} /><Page.Body>
    {error && <Alert variant="destructive"><AlertTitle>{t('settings.jobs.actionFailed')}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Section><Section.Header><div><h2 className="font-medium text-foreground">{t('settings.jobs.history')}</h2><p className="mt-1 text-sm text-muted-foreground">{t('settings.jobs.historyDescription')}</p></div></Section.Header><Section.Body>
      {jobs.isLoading ? <p role="status">{t('common.status.loading')}</p> : jobs.isError ? <p role="alert">{jobs.error.message}</p> : !jobs.data?.length ? <p>{t('settings.jobs.empty')}</p> : <Table><TableHeader><TableRow><TableHead>{t('settings.jobs.name')}</TableHead><TableHead>{t('settings.jobs.status')}</TableHead><TableHead>{t('settings.jobs.scheduled')}</TableHead><TableHead>{t('settings.jobs.progress')}</TableHead><TableHead>{t('settings.jobs.attempts')}</TableHead><TableHead>{t('settings.jobs.duration')}</TableHead><TableHead>{t('settings.jobs.actions')}</TableHead></TableRow></TableHeader><TableBody>
        {jobs.data.map(job => <TableRow key={job.id}><TableCell><span className="font-medium text-foreground">{job.name}</span>{job.error && <p className="max-w-xs truncate text-xs text-danger">{job.error.message}</p>}</TableCell><TableCell><StatusBadge color={job.status === 'failed' ? 'red' : job.status === 'succeeded' ? 'green' : job.status === 'running' ? 'blue' : job.status === 'queued' ? 'orange' : 'grey'}>{t(`settings.jobs.statuses.${job.status}`)}</StatusBadge></TableCell><TableCell>{formatDate(job.scheduledAt)}</TableCell><TableCell>{job.progress?.phase ?? (job.progress?.percent === undefined ? '—' : `${job.progress.percent}%`)}{job.progress?.percent !== undefined && <progress className="ms-2 w-20 align-middle" max={100} value={job.progress.percent} aria-label={`${job.progress.percent}%`} />}</TableCell><TableCell>{job.attempts}</TableCell><TableCell>{duration(job.startedAt, job.completedAt)}</TableCell><TableCell className="space-x-2">{job.status === 'failed' && <Button size="sm" variant="outline" loading={busy === job.id} onClick={() => void act(job, 'retry')}>{t('settings.jobs.retry')}</Button>}{['queued', 'running'].includes(job.status) && <Button size="sm" variant="outline" loading={busy === job.id} onClick={() => void act(job, 'cancel')}>{t('settings.jobs.cancel')}</Button>}</TableCell></TableRow>)}
      </TableBody></Table>}
    </Section.Body></Section>
  </Page.Body></Page>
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
  const [name, setName] = useState(configurable[0]?.name ?? '')
  const [input, setInput] = useState('{}')
  const [everyMs, setEveryMs] = useState('3600000')
  const [timeZone, setTimeZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  async function create(event: FormEvent) {
    event.preventDefault(); setError(undefined); setBusy('create')
    try {
      const parsed: unknown = JSON.parse(input)
      await client.createJobSchedule({ name, input: parsed, everyMs: Number(everyMs), timeZone })
      await queryClient.invalidateQueries({ queryKey: schedulesKey })
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(undefined) }
  }
  async function change(schedule: JobSchedule, action: 'toggle' | 'cancel' | 'update', nextEveryMs?: string) {
    if (action === 'cancel') {
      const accepted = await prompt(translate => ({ title: translate('settings.schedules.cancelTitle'), description: translate('settings.schedules.cancelDescription', { name: schedule.name }), confirmText: translate('settings.schedules.cancel'), cancelText: translate('common.cancel'), variant: 'danger' }))
      if (!accepted) return
    }
    setBusy(schedule.id); setError(undefined)
    try {
      if (action === 'toggle') await client.setJobScheduleActive(schedule.id, !schedule.active)
      if (action === 'cancel') await client.cancelJobSchedule(schedule.id)
      if (action === 'update') await client.updateJobSchedule(schedule.id, { everyMs: Number(nextEveryMs), timeZone: schedule.timeZone })
      await queryClient.invalidateQueries({ queryKey: schedulesKey })
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(undefined) }
  }
  return <Page><Page.Header title={t('settings.schedules.title')} subtitle={t('settings.schedules.description')} /><Page.Body>
    {error && <Alert variant="destructive"><AlertTitle>{t('settings.jobs.actionFailed')}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {configurable.length > 0 && <Section><Section.Header><h2 className="font-medium text-foreground">{t('settings.schedules.create')}</h2></Section.Header><Section.Body><form className="grid max-w-3xl gap-4" onSubmit={event => void create(event)}>
      <label className="grid gap-1 text-sm">{t('settings.schedules.job')}<Select value={name} onValueChange={value => setName(value ?? '')}><Select.Trigger aria-label={t('settings.schedules.job')}><Select.Value /></Select.Trigger><Select.Content>{configurable.map(job => <Select.Item key={job.name} value={job.name}>{job.name}</Select.Item>)}</Select.Content></Select></label>
      <label className="grid gap-1 text-sm">{t('settings.schedules.input')}<Textarea value={input} onChange={event => setInput(event.target.value)} aria-describedby="job-input-help" /><span id="job-input-help" className="text-xs text-muted-foreground">{t('settings.schedules.inputHelp')}</span></label>
      <div className="grid gap-4 sm:grid-cols-2"><label className="grid gap-1 text-sm">{t('settings.schedules.interval')}<Input type="number" min={1000} max={31536000000} value={everyMs} onChange={event => setEveryMs(event.target.value)} required /></label><label className="grid gap-1 text-sm">{t('settings.schedules.timeZone')}<Input value={timeZone} onChange={event => setTimeZone(event.target.value)} required /></label></div>
      <div><Button type="submit" loading={busy === 'create'}>{t('settings.schedules.create')}</Button></div>
    </form></Section.Body></Section>}
    <Section><Section.Header><div><h2 className="font-medium text-foreground">{t('settings.schedules.registered')}</h2><p className="mt-1 text-sm text-muted-foreground">{t('settings.schedules.policy')}</p></div></Section.Header><Section.Body>
      {query.isLoading ? <p role="status">{t('common.status.loading')}</p> : query.isError ? <p role="alert">{query.error.message}</p> : !query.data?.length ? <p>{t('settings.schedules.empty')}</p> : <Table><TableHeader><TableRow><TableHead>{t('settings.schedules.job')}</TableHead><TableHead>{t('settings.schedules.interval')}</TableHead><TableHead>{t('settings.schedules.timeZone')}</TableHead><TableHead>{t('settings.schedules.next')}</TableHead><TableHead>{t('settings.schedules.last')}</TableHead><TableHead>{t('settings.schedules.status')}</TableHead><TableHead>{t('settings.jobs.actions')}</TableHead></TableRow></TableHeader><TableBody>{query.data.map(schedule => <TableRow key={schedule.id}><TableCell>{schedule.name}</TableCell><TableCell><ScheduleInterval schedule={schedule} disabled={busy === schedule.id} onSave={value => void change(schedule, 'update', value)} /></TableCell><TableCell>{schedule.timeZone}</TableCell><TableCell>{formatDate(schedule.nextRunAt)}</TableCell><TableCell>{schedule.lastRunAt ? formatDate(schedule.lastRunAt) : '—'}</TableCell><TableCell><StatusBadge>{schedule.active ? t('settings.schedules.active') : t('settings.schedules.inactive')}</StatusBadge></TableCell><TableCell className="space-x-2"><Button size="sm" variant="outline" loading={busy === schedule.id} onClick={() => void change(schedule, 'toggle')}>{schedule.active ? t('settings.schedules.disable') : t('settings.schedules.activate')}</Button><Button size="sm" variant="destructive" loading={busy === schedule.id} onClick={() => void change(schedule, 'cancel')}>{t('settings.schedules.cancel')}</Button></TableCell></TableRow>)}</TableBody></Table>}
    </Section.Body></Section>
  </Page.Body></Page>
}

function ScheduleInterval({ schedule, disabled, onSave }: { schedule: JobSchedule; disabled: boolean; onSave(value: string): void }) {
  const { t } = useTranslation('dashboard')
  const [value, setValue] = useState(String(schedule.everyMs))
  return <div className="flex items-center gap-2"><Input className="w-32" aria-label={t('settings.schedules.intervalFor', { job: schedule.name })} type="number" min={1000} max={31536000000} value={value} onChange={event => setValue(event.target.value)} /><Button size="sm" variant="outline" disabled={disabled || Number(value) === schedule.everyMs} onClick={() => onSave(value)}>{t('settings.schedules.update')}</Button></div>
}

function formatDate(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString() }
function duration(startedAt?: string, completedAt?: string): string {
  if (!startedAt) return '—'
  const end = completedAt ? new Date(completedAt).getTime() : Date.now()
  const ms = Math.max(0, end - new Date(startedAt).getTime())
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
