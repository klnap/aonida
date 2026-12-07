import { Link } from '@tanstack/react-router'
import { Container, Heading, Text } from '@medusajs/ui'
import { useTranslation } from 'react-i18next'
import { dashboardRoutes } from '@aonida/cms/dashboard'

export function ExampleHome() {
  const { t } = useTranslation('dashboard')
  return <Container className="grid gap-4">
    <Heading level="h1">{t('navigation.dashboard')}</Heading>
    <Text>{t('developer.navigationExample.homeDescription')}</Text>
    <div className="flex flex-wrap gap-4">
      <Link to={dashboardRoutes.model} params={{ model: 'editorial' }} className="txt-small-plus text-ui-fg-interactive">{t('developer.navigationExample.editorialOverview')}</Link>
      <Link to={dashboardRoutes.media} search={{ stage: 'draft' }} className="txt-small-plus text-ui-fg-interactive">{t('navigation.media')}</Link>
    </div>
  </Container>
}

export function EditorialOverview() {
  const { t } = useTranslation('dashboard')
  return <Container className="grid gap-4">
    <Heading level="h1">{t('developer.navigationExample.editorialOverview')}</Heading>
    <Text>{t('developer.navigationExample.overviewDescription')}</Text>
    <Link to={dashboardRoutes.model} params={{ model: 'articles' }} className="txt-small-plus text-ui-fg-interactive">{t('developer.navigationExample.openArticles')}</Link>
  </Container>
}

export function WorkspaceGuide() {
  const { t } = useTranslation('dashboard')
  return <Container className="grid gap-4">
    <Heading level="h1">{t('developer.navigationExample.workspaceGuide')}</Heading>
    <Text>{t('developer.navigationExample.guideDescription')}</Text>
  </Container>
}

export function ModuleReference() {
  const { t } = useTranslation('dashboard')
  return <Container className="grid gap-4">
    <Heading level="h1">{t('developer.navigationExample.moduleReference')}</Heading>
    <Text>{t('developer.navigationExample.moduleDescription')}</Text>
  </Container>
}
