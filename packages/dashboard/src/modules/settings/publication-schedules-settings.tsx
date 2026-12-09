import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/button.js'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table.js'
import { Drawer } from '../../components/ui/drawer.js'
import { StatusBadge } from '../../components/status-badge.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { useDashboardClient } from '../../core/api/dashboard-queries.js'
import { dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { Page, Section } from '../../layouts/page.js'
import { dashboardErrorMessage } from '../../i18n/errors.js'
import type { DashboardPublicationSchedule } from '@aonida/backend/dashboard-contract'

const publicationSchedulesQueryKey = ['dashboard', 'publication-schedules'] as const

export function PublicationSchedulesSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const [selected, setSelected] = useState<DashboardPublicationSchedule>()
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('scheduleId')
    if (!id) return
    const controller = new AbortController()
    void client.getPublicationSchedule(id, controller.signal).then(setSelected, () => undefined)
    return () => controller.abort()
  }, [client])
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const query = useQuery({ queryKey: publicationSchedulesQueryKey, queryFn: ({ signal }) => client.listPublicationSchedules({ limit: 100 }, signal), refetchInterval: 10000 })
  async function act(schedule: DashboardPublicationSchedule, action: 'cancel' | 'retry') {
    setError(undefined)
    if (action === 'cancel' && !await prompt(translate => ({
      title: translate('publishing.scheduleCancelTitle'), description: translate('publishing.scheduleCancelDescription'),
      confirmText: translate('publishing.scheduleCancel'), cancelText: translate('common.actions.keep'), variant: 'danger',
    }))) return
    setBusy(schedule.id)
    try {
      if (action === 'cancel') await client.cancelPublicationSchedule(schedule.id, schedule.version)
      else await client.retryPublicationSchedule(schedule.id, schedule.version)
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
      await queryClient.invalidateQueries({ queryKey: publicationSchedulesQueryKey })
    } catch (reason) { setError(dashboardErrorMessage(t, reason)) }
    finally { setBusy(undefined) }
  }
  return <Page>
    <Page.Header title={t('publishing.scheduleOverview')} subtitle={t('publishing.scheduleOverviewDescription')} />
    <Page.Body><Section><Section.Body>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {query.isLoading ? <p role="status">{t('common.status.loading')}</p> : query.isError ? <p role="alert">{query.error.message}</p> : !query.data?.length ? <p>{t('publishing.scheduleOverviewEmpty')}</p> :
        <Table><TableHeader><TableRow><TableHead>{t('publishing.scheduleTarget')}</TableHead><TableHead>{t('publishing.scheduleIntent')}</TableHead><TableHead>{t('publishing.scheduleStartsAt')}</TableHead><TableHead>{t('publishing.scheduleStatusLabel')}</TableHead><TableHead>{t('settings.jobs.actions')}</TableHead></TableRow></TableHeader>
          <TableBody>{query.data.map(schedule => <TableRow key={schedule.id}>
            <TableCell><Link to={dashboardRoutes.document} params={{ model: schedule.model, id: schedule.documentId }} search={{ stage: 'draft', locale: schedule.locales[0] }} className="underline-offset-4 hover:underline">
              {schedule.model} · {schedule.documentId}</Link><p className="text-xs text-muted-foreground">{schedule.locales.length ? schedule.locales.join(', ') : t('publishing.allContent')} · {t('publishing.scheduleReviewedVersion', { version: schedule.expectedVersion })}</p></TableCell>
            <TableCell>{t(schedule.action === 'publish' ? 'publishing.schedulePublish' : 'publishing.scheduleUnpublish')}{schedule.endsAt && <p className="text-xs text-muted-foreground">{t('publishing.scheduleEndsAt')}: {formatScheduleTime(schedule.endsAt, schedule.timeZone)}</p>}</TableCell>
            <TableCell>{formatScheduleTime(schedule.startsAt, schedule.timeZone)}<p className="text-xs text-muted-foreground">{schedule.timeZone}</p></TableCell>
            <TableCell><button type="button" className="underline-offset-4 hover:underline" onClick={() => setSelected(schedule)}><StatusBadge>{t(`publishing.scheduleStatus.${schedule.status}`)}</StatusBadge><span className="sr-only">{t('settings.jobs.details')}</span></button>
              {schedule.failure && <p className="max-w-xs text-xs text-danger">{schedule.failure.message}</p>}</TableCell>
            <TableCell className="space-x-2">{schedule.status === 'failed' && <Button size="sm" variant="outline" loading={busy === schedule.id} onClick={() => void act(schedule, 'retry')}>{t('publishing.scheduleRetry')}</Button>}
              {schedule.status === 'scheduled' && <Button size="sm" variant="outline" loading={busy === schedule.id} onClick={() => void act(schedule, 'cancel')}>{t('publishing.scheduleCancel')}</Button>}</TableCell>
          </TableRow>)}</TableBody></Table>}
    </Section.Body></Section></Page.Body>
    <Drawer.Root open={Boolean(selected)} onOpenChange={open => { if (!open) setSelected(undefined) }}>
      <Drawer.Content><Drawer.Header><div><Drawer.Title>{t('publishing.scheduleDetails')}</Drawer.Title><Drawer.Description>{selected?.id}</Drawer.Description></div></Drawer.Header><Drawer.Body>
        {selected && <div className="grid gap-5 text-sm"><dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-muted-foreground">{t('publishing.scheduleStatusLabel')}</dt><dd>{t(`publishing.scheduleStatus.${selected.status}`)}</dd></div>
          <div><dt className="text-muted-foreground">{t('publishing.scheduleReviewedRevision')}</dt><dd>v{selected.expectedVersion}</dd></div>
          <div><dt className="text-muted-foreground">{t('publishing.scheduleStartsAt')}</dt><dd>{formatScheduleTime(selected.startsAt, selected.timeZone)} · {selected.timeZone}</dd></div>
          {selected.endsAt && <div><dt className="text-muted-foreground">{t('publishing.scheduleEndsAt')}</dt><dd>{formatScheduleTime(selected.endsAt, selected.timeZone)}</dd></div>}</dl>
          {selected.failure && <section><h3 className="font-medium">{t('settings.jobs.actionFailed')}</h3><p role="alert" className="mt-1 text-danger">{selected.failure.code}: {selected.failure.message}</p></section>}
          {[selected.startExecution, selected.endExecution].filter(Boolean).map(execution => <section key={execution!.id}><h3 className="font-medium">{execution!.name}</h3><p>{execution!.status} · {t('settings.jobs.attempts')}: {execution!.attempts}</p>
            {execution!.attemptHistory?.map(attempt => <p key={attempt.attempt} className="mt-1 text-muted-foreground">#{attempt.attempt} · {attempt.status}{attempt.error ? ` · ${attempt.error.message}` : ''}</p>)}</section>)}
        </div>}
      </Drawer.Body></Drawer.Content>
    </Drawer.Root>
  </Page>
}

function formatScheduleTime(instant: string, timeZone: string): string {
  return new Date(instant).toLocaleString(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' })
}
