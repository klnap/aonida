import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Page, dashboardRoutes } from 'aonida/dashboard'

export function ExampleHome() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header><div className="min-w-0"><Page.Title>{t('navigation.dashboard')}</Page.Title><Page.Description>{t('developer.navigationExample.homeDescription')}</Page.Description></div></Page.Header>
    <Page.Main className="flex-row flex-wrap">
      <Link to={dashboardRoutes.model} params={{ model: 'editorial' }} className="text-sm text-ui-fg-interactive">{t('developer.navigationExample.editorialOverview')}</Link>
      <Link to={dashboardRoutes.media} search={{ stage: 'draft' }} className="text-sm text-ui-fg-interactive">{t('navigation.media')}</Link>
    </Page.Main>
  </Page>
}

export function EditorialOverview() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header><div className="min-w-0"><Page.Title>{t('developer.navigationExample.editorialOverview')}</Page.Title><Page.Description>{t('developer.navigationExample.overviewDescription')}</Page.Description></div></Page.Header>
    <Page.Main><Link to={dashboardRoutes.model} params={{ model: 'articles' }} className="text-sm text-ui-fg-interactive">{t('developer.navigationExample.openArticles')}</Link></Page.Main>
  </Page>
}

export function WorkspaceGuide() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header><div className="min-w-0"><Page.Title>{t('developer.navigationExample.workspaceGuide')}</Page.Title><Page.Description>{t('developer.navigationExample.guideDescription')}</Page.Description></div></Page.Header>
  </Page>
}

export function ModuleReference() {
  const { t } = useTranslation('dashboard')
  return <Page>
    <Page.Header><div className="min-w-0"><Page.Title>{t('developer.navigationExample.moduleReference')}</Page.Title><Page.Description>{t('developer.navigationExample.moduleDescription')}</Page.Description></div></Page.Header>
  </Page>
}
