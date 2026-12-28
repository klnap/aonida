import { Container, Heading, Text } from 'aonida/ui'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'

const queryKey = ['dashboard', 'account', 'applications']

/** Keep the authorized capability status visible while Remote MCP is disabled. */
export function ConnectedApplications() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const applications = useQuery({ queryKey, queryFn: () => client.listApplications(), staleTime: 0 })
  const remote = applications.data?.remote

  return <Container className="grid gap-4 p-5">
    <div>
      <Heading level="h2">{t('account.apps.title')}</Heading>
      <Text size="small" className="text-ui-fg-subtle">{t('account.apps.description')}</Text>
    </div>
    {applications.isError
      ? <Text size="small" className="text-ui-fg-error">{t('account.apps.loadFailed')}</Text>
      : remote?.enabled === false
        ? <Text size="small" className="text-ui-fg-subtle">{t('account.apps.disabled')}</Text>
        : applications.data?.applications.map(application => (
          <section key={application.id} className="grid gap-1">
            <Text size="small">{application.name}</Text>
            <Text size="xsmall" className="text-ui-fg-subtle">{application.redirectUris.join(', ')}</Text>
          </section>
        ))}
  </Container>
}
