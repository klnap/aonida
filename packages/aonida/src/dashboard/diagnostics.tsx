import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { DashboardPage } from './navigation/dashboard-navigation.js'
import { useDashboardClient } from './api/dashboard-queries.js'
import { ErrorPanel } from './components/dashboard-states.js'
import { Skeleton } from './components/ui/skeleton.js'
import { Heading, Text } from './components/ui/typography.js'
import { StatusBadge } from './components/status-badge.js'
import { Page, Section } from './layouts/page.js'
import { icons } from './components/icons.js'
import type { DiagnosticStatus } from 'aonida/contracts/dashboard'

const colors: Record<DiagnosticStatus, 'green' | 'grey' | 'red' | 'orange'> = {
  healthy: 'green', disabled: 'grey', unknown: 'grey', misconfigured: 'red', unavailable: 'red', degraded: 'orange',
}

export const diagnosticsDashboardPage: DashboardPage = {
  id: 'system-diagnostics', path: '/settings/diagnostics', label: 'Diagnostics', labelKey: 'settings.diagnostics.title',
  icon: icons.navigation.developer, settings: { group: 'system' }, component: DiagnosticsPage,
}

function DiagnosticsPage() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const query = useQuery({
    queryKey: ['dashboard', 'runtime-diagnostics'],
    queryFn: ({ signal }) => client.getDiagnostics(signal),
    refetchInterval: 30_000,
  })
  if (query.isPending) return <div role="status" aria-label={t('common.status.loading')} className="grid gap-3"><Skeleton className="h-8 w-56" /><Skeleton className="h-36 w-full" /></div>
  if (query.error) return <ErrorPanel title={t('settings.diagnostics.title')} error={query.error} retry={() => void query.refetch()} retrying={query.isFetching} />
  const checks = query.data.checks
  return <Page>
    <Page.Header><div className="min-w-0"><Page.Title>{t('settings.diagnostics.title')}</Page.Title><Page.Description>{t('settings.diagnostics.description')}</Page.Description></div></Page.Header>
    <Page.Main>
      <Section>
        <Section.Header><Section.Title>{t('settings.diagnostics.capabilities')}</Section.Title>
          <Text size="small" className="text-ui-fg-subtle">{t('settings.diagnostics.refresh')}</Text>
        </Section.Header>
        <Section.Body>
          {checks.length === 0 ? <Text>{t('settings.diagnostics.empty')}</Text> : <ul className="divide-y divide-ui-border-base">
            {checks.map(check => <li key={`${check.capability}:${check.code}`} className="grid min-w-0 gap-2 py-4 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <Heading level="h3" className="wrap-anywhere">{check.capability}</Heading>
                <StatusBadge color={colors[check.status]}>{t(`settings.diagnostics.status.${check.status}`)}</StatusBadge>
              </div>
              <Text className="wrap-anywhere">{check.message}</Text>
              {check.remediation && <Text size="small" className="wrap-anywhere text-ui-fg-subtle">{t('settings.diagnostics.next', { action: check.remediation })}</Text>}
              {check.location && <Text size="small" className="font-mono text-ui-fg-subtle">{check.location.file}:{check.location.line}:{check.location.column}</Text>}
              {check.correlationId && <Text size="small" className="font-mono text-ui-fg-subtle">{t('settings.diagnostics.correlation', { id: check.correlationId })}</Text>}
            </li>)}
          </ul>}
        </Section.Body>
      </Section>
    </Page.Main>
  </Page>
}
