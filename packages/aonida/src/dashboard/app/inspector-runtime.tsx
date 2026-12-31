import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useDashboardClient } from '../api/dashboard-queries.js'
import type { DashboardClient } from '../api/client.js'
import { InspectorRules, InspectorSaves } from '../models/components/save-inspector.js'
import { InspectorTranslations } from './inspector-translations.js'
import type { DashboardI18nResources } from '../i18n/types.js'
import type { DashboardRouterInstance } from './dashboard.js'

type QueryLifecycle = Readonly<Record<'pending' | 'success' | 'error' | 'fetching' | 'paused', number>>

export function queryLifecycle(queryClient: { getQueryCache(): { getAll(): readonly { state: { status: string; fetchStatus: string } }[] } }): QueryLifecycle {
  const result: Record<'pending' | 'success' | 'error' | 'fetching' | 'paused', number> = {
    pending: 0, success: 0, error: 0, fetching: 0, paused: 0,
  }
  for (const query of queryClient.getQueryCache().getAll()) {
    if (query.state.status === 'pending') result.pending++
    else if (query.state.status === 'success') result.success++
    else if (query.state.status === 'error') result.error++
    if (query.state.fetchStatus === 'fetching') result.fetching++
    else if (query.state.fetchStatus === 'paused') result.paused++
  }
  return result
}

type Registrations = readonly { name: string; owner?: string }[] | undefined

export function inspectorJobsQueryOptions(client: Pick<DashboardClient, 'listJobs'>, scope: string) {
  return {
    queryKey: ['dashboard', 'inspector', 'jobs', scope] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const { results } = await client.listJobs({ pagination: { page: 1, limit: 10 } }, signal)
      return results.map(({ id, name, status, attempts, scheduledAt, progress }) => {
        const percent = progress?.percent
        return { id, name, status, attempts, scheduledAt,
          percent: typeof percent === 'number' && percent >= 0 && percent <= 100 ? percent : undefined }
      })
    },
    gcTime: 0,
    refetchOnMount: 'always' as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false as const,
    retry: false as const,
  }
}

export function DashboardInspectorRuntime({ resources, jobsScope, registrations }: {
  resources?: DashboardI18nResources | undefined
  jobsScope?: string | false | undefined
  registrations?: Registrations
}) {
  const { t } = useTranslation('dashboard')
  const route = useRouterState<DashboardRouterInstance, {
    routeId: string
    status: string
    loading: boolean
    matches: number
    pendingMatches: number
    errorMatches: number
  }>({ select: state => {
    const matches = state.matches
    return {
      routeId: matches.at(-1)?.routeId ?? 'none',
      status: state.status,
      loading: state.isLoading,
      matches: matches.length,
      pendingMatches: matches.filter(match => match.status === 'pending').length,
      errorMatches: matches.filter(match => match.status === 'error').length,
    }
  } })
  const queryClient = useQueryClient()
  const [queries, setQueries] = useState(() => queryLifecycle(queryClient))
  useEffect(() => {
    let disposed = false
    let queued = false
    setQueries(queryLifecycle(queryClient))
    const unsubscribe = queryClient.getQueryCache().subscribe(event => {
      // Rendering RecentJobs updates observer options without changing lifecycle counts.
      if (event?.type === 'observerOptionsUpdated') return
      // Query observers can report changes while the editor is rendering.
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (!disposed) setQueries(queryLifecycle(queryClient))
      })
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [queryClient])

  return <section aria-label={t('extensionInspector.runtimeTitle')} className="space-y-2">
    <InspectorSaves />
    <InspectorRules />
    {resources && <InspectorTranslations resources={resources} />}
    <h3 className="text-sm font-semibold">{t('extensionInspector.runtimeTitle')}</h3>
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
      <dt>{t('extensionInspector.routeId')}</dt><dd className="break-all font-mono">{route.routeId}</dd>
      <dt>{t('extensionInspector.routerStatus')}</dt><dd>{route.status}</dd>
      <dt>{t('extensionInspector.navigationLoading')}</dt><dd>{t(route.loading ? 'extensionInspector.yes' : 'extensionInspector.no')}</dd>
      <dt>{t('extensionInspector.matchedRoutes')}</dt><dd>{route.matches}</dd>
      <dt>{t('extensionInspector.pendingRouteMatches')}</dt><dd>{route.pendingMatches}</dd>
      <dt>{t('extensionInspector.failedRouteMatches')}</dt><dd>{route.errorMatches}</dd>
      <dt>{t('extensionInspector.queries')}</dt><dd>{queries.pending + queries.success + queries.error}</dd>
      <dt>{t('extensionInspector.pendingQueries')}</dt><dd>{queries.pending}</dd>
      <dt>{t('extensionInspector.successfulQueries')}</dt><dd>{queries.success}</dd>
      <dt>{t('extensionInspector.failedQueries')}</dt><dd>{queries.error}</dd>
      <dt>{t('extensionInspector.fetchingQueries')}</dt><dd>{queries.fetching}</dd>
      <dt>{t('extensionInspector.pausedQueries')}</dt><dd>{queries.paused}</dd>
    </dl>
    {jobsScope === false && <p>{t('extensionInspector.jobsDisabled')}</p>}
    {jobsScope && <InspectorJobs key={jobsScope} scope={jobsScope} registrations={registrations} />}
  </section>
}

function InspectorJobs({ scope, registrations }: { scope: string; registrations: Registrations }) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  return <section aria-label={t('extensionInspector.jobsTitle')} className="space-y-2">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {t('extensionInspector.jobsTitle')}
    </button>
    {open && <RecentJobs scope={scope} registrations={registrations} />}
  </section>
}

function RecentJobs({ scope, registrations }: { scope: string; registrations: Registrations }) {
  const client = useDashboardClient()
  const { t } = useTranslation('dashboard')
  const [selectedId, setSelectedId] = useState<string>()
  const jobs = useQuery(inspectorJobsQueryOptions(client, scope))
  return <>
      <header className="flex items-center justify-between gap-2">
        <button type="button" disabled={jobs.isFetching} onClick={() => {
          setSelectedId(undefined)
          void jobs.refetch()
        }}>
          {t(jobs.isFetching ? 'extensionInspector.jobsRefreshing' : 'extensionInspector.jobsRefresh')}
        </button>
      </header>
      {jobs.isLoading ? <p role="status">{t('extensionInspector.jobsLoading')}</p>
        : jobs.isError ? <p role="alert">{t('extensionInspector.jobsUnavailable')}</p>
          : !jobs.data?.length ? <p>{t('extensionInspector.jobsEmpty')}</p>
            : <>
              <p className="text-xs">{t('extensionInspector.jobsPartial')}</p>
              <ul className="space-y-2">
              {jobs.data.map(job => <li key={job.id} className="rounded border border-ui-border-base p-2">
                <p className="break-all font-medium">{job.name}</p>
                <p className="break-all text-xs">{job.id}</p>
                <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 break-words text-xs">
                  <dt>{t('extensionInspector.jobOwner')}</dt>
                  <dd>{registrations?.find(entry => entry.name === job.name)?.owner ?? t('extensionInspector.jobUnknown')}</dd>
                  <dt>{t('extensionInspector.jobStatus')}</dt>
                  <dd>{t(`settings.jobs.statuses.${job.status}`)}</dd>
                  <dt>{t('extensionInspector.jobAttempts')}</dt>
                  <dd>{job.attempts}</dd>
                  <dt>{t('settings.jobs.progress')}</dt>
                  <dd>{job.percent === undefined ? t('extensionInspector.jobUnknown') : `${job.percent}%`}</dd>
                  <dt>{t('extensionInspector.jobScheduled')}</dt>
                  <dd>{job.scheduledAt}</dd>
                </dl>
                <button type="button" aria-expanded={selectedId === job.id}
                  onClick={() => setSelectedId(selectedId === job.id ? undefined : job.id)}>
                  {t('extensionInspector.lastAttempt')}<span className="sr-only"> {job.id}</span>
                </button>
                {selectedId === job.id && <LastAttempt scope={scope} id={job.id} />}
              </li>)}
              </ul>
            </>}
  </>
}

function LastAttempt({ scope, id }: { scope: string; id: string }) {
  const client = useDashboardClient()
  const { t } = useTranslation('dashboard')
  const detail = useQuery({
    queryKey: ['dashboard', 'inspector', 'jobs', scope, id],
    queryFn: async ({ signal }) => {
      const { attemptHistory } = await client.getJob(id, signal).catch(() => {
        throw new Error('Job attempt unavailable')
      })
      if (!Array.isArray(attemptHistory)) return null
      const last = attemptHistory.at(-1)
      if (!last || !Number.isSafeInteger(last.attempt) || last.attempt < 1 ||
        !['running', 'succeeded', 'retrying', 'failed', 'cancelled', 'lease_lost'].includes(last.status)) return null
      return {
        attempt: last.attempt, status: last.status,
        startedAt: attemptTime(last.startedAt), finishedAt: attemptTime(last.finishedAt),
      }
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
    retry: false,
  })
  if (detail.isPending) return <p role="status">{t('common.status.loading')}</p>
  if (detail.isError) return <p role="alert">{t('settings.jobs.loadFailed')}</p>
  if (!detail.data) return <p>{t('extensionInspector.jobUnknown')}</p>
  const { attempt, status, startedAt, finishedAt } = detail.data
  return <div className="break-words text-xs">
    <p>#{attempt} · {status === 'retrying' ? t('extensionInspector.jobRetrying')
      : status === 'lease_lost' ? t('extensionInspector.jobLeaseLost') : t(`settings.jobs.statuses.${status}`)}</p>
    <p>{t('extensionInspector.jobStarted')}: {startedAt ?? t('extensionInspector.jobUnknown')}</p>
    <p>{t('extensionInspector.jobFinished')}: {finishedAt ?? t('extensionInspector.jobUnknown')}</p>
  </div>
}

function attemptTime(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined
}
