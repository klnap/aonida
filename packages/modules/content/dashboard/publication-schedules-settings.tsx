import { dashboardActions } from 'aonida/contracts/dashboard'
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Drawer, StatusBadge } from 'aonida/ui'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { dashboardErrorMessage } from 'aonida/dashboard/i18n/errors.js'
import type { DashboardPublicationSchedule } from 'aonida/contracts/dashboard'

const publicationSchedulesQueryKey = ['dashboard', 'publication-schedules'] as const

export function PublicationSchedulesSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const bootstrap = useBootstrap().data
  const retryAllowed = (schedule: DashboardPublicationSchedule) => bootstrap?.models.some(model =>
    model.id === schedule.model && dashboardActions(model)[schedule.action] && (!schedule.endsAt || dashboardActions(model).unpublish))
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
  const [page, setPage] = useState(1)
  const query = useQuery({ queryKey: [...publicationSchedulesQueryKey, 'page', page],
    queryFn: ({ signal }) => client.listPublicationSchedules({ pagination: { page, limit: 50 } }, signal) })
  const info = query.data?.pagination

  async function act(schedule: DashboardPublicationSchedule, action: 'cancel' | 'retry') {
    setError(undefined)
    if (action === 'retry' && !retryAllowed(schedule)) return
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
    <Page.Header><div className="min-w-0"><Page.Title>{t('publishing.scheduleOverview')}</Page.Title><Page.Description>{t('publishing.scheduleOverviewDescription')}</Page.Description></div></Page.Header>
    <Page.Main><Section><Section.Body>
      {error && <p role="alert" className="mb-3 text-sm text-ui-tag-red-text">{error}</p>}
      {query.isLoading ? <p role="status">{t('common.status.loading')}</p> : query.isError ? <p role="alert">{query.error.message}</p> : !query.data?.results.length ? <p>{t('publishing.scheduleOverviewEmpty')}</p> :
        <Table><TableHeader><TableRow><TableHead>{t('publishing.scheduleTarget')}</TableHead><TableHead>{t('publishing.scheduleIntent')}</TableHead><TableHead>{t('publishing.scheduleStartsAt')}</TableHead><TableHead>{t('publishing.scheduleStatusLabel')}</TableHead><TableHead>{t('settings.jobs.actions')}</TableHead></TableRow></TableHeader>
          <TableBody>{query.data.results.map(schedule => <TableRow key={schedule.id}>
            <TableCell><Link to={dashboardRoutes.document} params={{ model: schedule.model, id: schedule.documentId }} search={{ stage: 'draft', locale: schedule.locales[0] }} className="underline-offset-4 hover:underline">
              {schedule.model} · {schedule.documentId}</Link><p className="text-xs text-ui-fg-subtle">{schedule.locales.length ? schedule.locales.join(', ') : t('publishing.allContent')} · {t('publishing.scheduleReviewedVersion', { version: schedule.expectedVersion })}</p></TableCell>
            <TableCell>{t(schedule.action === 'publish' ? 'publishing.schedulePublish' : 'publishing.scheduleUnpublish')}{schedule.endsAt && <p className="text-xs text-ui-fg-subtle">{t('publishing.scheduleEndsAt')}: {formatScheduleTime(schedule.endsAt, schedule.timeZone)}</p>}</TableCell>
            <TableCell>{formatScheduleTime(schedule.startsAt, schedule.timeZone)}<p className="text-xs text-ui-fg-subtle">{schedule.timeZone}</p></TableCell>
            <TableCell><button type="button" className="underline-offset-4 hover:underline" onClick={() => setSelected(schedule)}><StatusBadge>{t(`publishing.scheduleStatus.${schedule.status}`)}</StatusBadge><span className="sr-only">{t('settings.jobs.details')}</span></button>
              {schedule.failure && <p className="max-w-xs text-xs text-ui-tag-red-text">{schedule.failure.message}</p>}</TableCell>
            <TableCell className="space-x-2">{schedule.status === 'failed' && retryAllowed(schedule) && <Button type="button" size="sm" variant="secondary" loading={busy === schedule.id} onClick={() => void act(schedule, 'retry')}>{t('publishing.scheduleRetry')}</Button>}
              {schedule.status === 'scheduled' && <Button type="button" size="sm" variant="secondary" loading={busy === schedule.id} onClick={() => void act(schedule, 'cancel')}>{t('publishing.scheduleCancel')}</Button>}</TableCell>
          </TableRow>)}</TableBody></Table>}
      {info && info.mode === 'page' && (info.nav.has.prev || info.nav.has.next) && <div className="flex gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={!info.nav.has.prev} onClick={() => setPage(page - 1)}>{t('common.actions.previous')}</Button>
        <Button type="button" variant="secondary" size="sm" disabled={!info.nav.has.next} onClick={() => setPage(page + 1)}>{t('common.actions.next')}</Button>
      </div>}
    </Section.Body></Section></Page.Main>
    <Drawer.Root open={Boolean(selected)} onOpenChange={open => { if (!open) setSelected(undefined) }}>
      <Drawer.Content><Drawer.Header><div><Drawer.Title>{t('publishing.scheduleDetails')}</Drawer.Title><Drawer.Description>{selected?.id}</Drawer.Description></div></Drawer.Header><Drawer.Body>
        {selected && <div className="grid gap-5 text-sm"><dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-ui-fg-subtle">{t('publishing.scheduleStatusLabel')}</dt><dd>{t(`publishing.scheduleStatus.${selected.status}`)}</dd></div>
          <div><dt className="text-ui-fg-subtle">{t('publishing.scheduleReviewedRevision')}</dt><dd>v{selected.expectedVersion}</dd></div>
          <div><dt className="text-ui-fg-subtle">{t('publishing.scheduleStartsAt')}</dt><dd>{formatScheduleTime(selected.startsAt, selected.timeZone)} · {selected.timeZone}</dd></div>
          {selected.endsAt && <div><dt className="text-ui-fg-subtle">{t('publishing.scheduleEndsAt')}</dt><dd>{formatScheduleTime(selected.endsAt, selected.timeZone)}</dd></div>}</dl>
          {selected.failure && <section><h3 className="font-medium">{t('settings.jobs.actionFailed')}</h3><p role="alert" className="mt-1 text-ui-tag-red-text">{selected.failure.code}: {selected.failure.message}</p></section>}
          {[selected.startExecution, selected.endExecution].filter(Boolean).map(execution => <section key={execution!.id}><h3 className="font-medium">{execution!.name}</h3><p>{execution!.status} · {t('settings.jobs.attempts')}: {execution!.attempts}</p>
            {execution!.attemptHistory?.map(attempt => <p key={attempt.attempt} className="mt-1 text-ui-fg-subtle">#{attempt.attempt} · {attempt.status}{attempt.error ? ` · ${attempt.error.message}` : ''}</p>)}</section>)}
        </div>}
      </Drawer.Body></Drawer.Content>
    </Drawer.Root>
  </Page>
}

function formatScheduleTime(instant: string, timeZone: string): string {
  return new Date(instant).toLocaleString(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' })
}
