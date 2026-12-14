import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Page, dashboardRoutes } from 'aonida/dashboard'

export function ExampleHome() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header title={t('navigation.dashboard')} subtitle={t('developer.navigationExample.homeDescription')} />
    <div className="flex flex-wrap gap-4">
      <Link to={dashboardRoutes.model} params={{ model: 'editorial' }} className="text-sm text-ui-fg-interactive">{t('developer.navigationExample.editorialOverview')}</Link>
      <Link to={dashboardRoutes.media} search={{ stage: 'draft' }} className="text-sm text-ui-fg-interactive">{t('navigation.media')}</Link>
    </div>
  </Page>
}

export function EditorialOverview() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header title={t('developer.navigationExample.editorialOverview')} subtitle={t('developer.navigationExample.overviewDescription')} />
    <Link to={dashboardRoutes.model} params={{ model: 'articles' }} className="text-sm text-ui-fg-interactive">{t('developer.navigationExample.openArticles')}</Link>
  </Page>
}

export function WorkspaceGuide() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header title={t('developer.navigationExample.workspaceGuide')} subtitle={t('developer.navigationExample.guideDescription')} />
  </Page>
}

export function ModuleReference() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header title={t('developer.navigationExample.moduleReference')} subtitle={t('developer.navigationExample.moduleDescription')} />
  </Page>
}
