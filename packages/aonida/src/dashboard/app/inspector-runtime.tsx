import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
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

export function DashboardInspectorRuntime({ resources }: { resources?: DashboardI18nResources | undefined }) {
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
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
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
  </section>
}
