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
import type { DiagnosticCheck, DiagnosticStatus } from 'aonida/contracts/dashboard'

const colors: Record<DiagnosticStatus, 'green' | 'grey' | 'red' | 'orange'> = {
  healthy: 'green', disabled: 'grey', unknown: 'grey', misconfigured: 'red', unavailable: 'red', degraded: 'orange',
}

export const diagnosticsDashboardPage: DashboardPage = {
  id: 'system-diagnostics', path: '/settings/diagnostics', label: 'Diagnostics', labelKey: 'settings.diagnostics.title',
  icon: icons.navigation.developer, settings: { group: 'system' }, component: DiagnosticsPage,
}

function SourceLocation({ location }: { location: DiagnosticCheck['location'] }) {
  if (!location) return null
  const { file, line, column } = location
  if (file.startsWith('/') || !/^[\w./ -]{1,240}\.[cm]?[jt]sx?$/.test(file) ||
      /(^|\/)(\.\.|node_modules|\.aonida)\//.test(file) ||
      !Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) return null
  return <Text size="small" className="font-mono wrap-anywhere">{file}:{line}:{column}</Text>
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
  const startup = query.data.development?.diagnostic
  const phase = startup?.phase ?? query.data.development?.phase
  const lastSuccessfulRefresh = query.dataUpdatedAt > 0 ? new Date(query.dataUpdatedAt) : undefined
  return <Page>
    <Page.Header title={t('settings.diagnostics.title')} subtitle={t('settings.diagnostics.description')} />
    {lastSuccessfulRefresh && <Text size="small" className="text-ui-fg-subtle">
      {t('settings.diagnostics.lastSuccessfulRefresh')} <time dateTime={lastSuccessfulRefresh.toISOString()}>
        {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(lastSuccessfulRefresh)}
      </time>
    </Text>}
    {startup && <Section>
      <Section.Header><Section.Title>{t('settings.diagnostics.startup')}</Section.Title></Section.Header>
      <Section.Body>
        <div className="grid gap-2">
          <Text>{startup.code}: {startup.message}</Text>
          {phase && <Text size="small">{t(`settings.diagnostics.phase.${phase}`)}</Text>}
          <Text size="small">{t(`settings.diagnostics.severity.${startup.severity}`)}</Text>
          <SourceLocation location={startup.location} />
          {startup.owner && <Text size="small">{t('settings.diagnostics.owner', { value: startup.owner })}</Text>}
          {startup.declarationPath && <Text size="small">{t('settings.diagnostics.declaration', { value: startup.declarationPath })}</Text>}
          {startup.dependencyChain && <Text size="small">{t('settings.diagnostics.dependency', { value: startup.dependencyChain.join(' → ') })}</Text>}
          {startup.remediation && <Text size="small" className="text-ui-fg-subtle">{startup.remediation}</Text>}
        </div>
      </Section.Body>
    </Section>}
    <Section>
      <Section.Header><Section.Title>{t('settings.diagnostics.capabilities')}</Section.Title>
        <Text size="small" className="text-ui-fg-subtle">{t('settings.diagnostics.refresh')}</Text>
      </Section.Header>
      <Section.Body>
        {checks.length === 0 ? <Text>{t('settings.diagnostics.empty')}</Text> : <ul className="divide-y divide-ui-border-base">
          {checks.map(check => <li key={JSON.stringify([check.capability, check.code, check.owner, check.declarationPath, check.dependencyChain])} className="grid min-w-0 gap-2 py-4 first:pt-0 last:pb-0">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <Heading level="h3" className="wrap-anywhere">{check.capability}</Heading>
              <StatusBadge color={colors[check.status]}>{t(`settings.diagnostics.status.${check.status}`)}</StatusBadge>
            </div>
            <Text className="wrap-anywhere">{check.message}</Text>
            <Text size="small" className="font-mono wrap-anywhere">{check.code}</Text>
            <Text size="small">{t(`settings.diagnostics.severity.${check.severity}`)}</Text>
            {check.evidence && <Text size="small">{t(`settings.diagnostics.evidence.${check.evidence}`)}</Text>}
            {check.owner && <Text size="small">{t('settings.diagnostics.owner', { value: check.owner })}</Text>}
            {check.declarationPath && <Text size="small">{t('settings.diagnostics.declaration', { value: check.declarationPath })}</Text>}
            {check.dependencyChain && <Text size="small">{t('settings.diagnostics.dependency', { value: check.dependencyChain.join(' → ') })}</Text>}
            {check.remediation && <Text size="small" className="wrap-anywhere text-ui-fg-subtle">{t('settings.diagnostics.next', { action: check.remediation })}</Text>}
            <SourceLocation location={check.location} />
            {check.correlationId && <Text size="small" className="font-mono text-ui-fg-subtle">{t('settings.diagnostics.correlation', { id: check.correlationId })}</Text>}
          </li>)}
        </ul>}
      </Section.Body>
    </Section>
  </Page>
}
