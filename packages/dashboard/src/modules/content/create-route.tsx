import { dashboardBasePath, dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useNavigate, useRouter } from '@tanstack/react-router'
import { Button } from '../../components/ui/button.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { CreateDocumentForm } from './editor.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { creationTitle } from '../../components/dashboard-format.js'
import { refreshEditorialFeed, refreshMediaQueries, useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { resolveLocaleScope } from '../../core/workspace/locale-scope.js'
import type { ReactNode } from 'react'
type UI = ReactNode
const createRouteApi = getRouteApi(dashboardRoutes.create)

export function CreateRoute(): UI {
  const { t } = useTranslation('dashboard')
  const router = useRouter()
  const queryClient = useQueryClient()
  const { model: id } = createRouteApi.useParams()
  const search = createRouteApi.useSearch()
  const bootstrap = useBootstrap()
  const client = useDashboardClient()
  const navigate = useNavigate()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  if (!model || model.singleton) return null

  const { activeLocale: locale, selection } = resolveLocaleScope(bootstrap.data, model, search.locale)
  const dismiss = (): void => {
    const { pathname, state } = router.state.location
    const origin = state.collectionCreateFrom?.replace(/\/$/, '')
    if (origin && (origin === dashboardBasePath || pathname.replace(/\/$/, '') === `${origin}/create`) && router.history.canGoBack()) {
      router.history.back()
      return
    }
    void navigate({ to: dashboardRoutes.model, params: { model: id }, search, replace: true, resetScroll: false })
  }
  const restoreFocus = (event: Event): void => {
    if (!router.state.matches.some(match => match.routeId === dashboardRoutes.modelIndex && match.params.model === id)) return
    const trigger = document.getElementById('collection-create-trigger')
    if (trigger) {
      event.preventDefault()
      trigger.focus({ preventScroll: true })
    }
  }

  if (search.stage === 'published' || bootstrap.data?.mutationsAllowed !== true) return <FocusModal open onOpenChange={open => { if (!open) dismiss() }}>
    <FocusModal.Content onCloseAutoFocus={restoreFocus}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{creationTitle(model, t)}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0 overflow-auto">
        <FocusModal.Description className="mx-auto max-w-xl p-6">{t(search.stage === 'published' ? 'editor.creation.readOnly' : 'errors.methodUnavailable')}</FocusModal.Description>
      </FocusModal.Body>
    </FocusModal.Content>
  </FocusModal>

  if (model.localization !== 'none' && !locale) return <FocusModal open onOpenChange={open => { if (!open) dismiss() }}>
    <FocusModal.Content onCloseAutoFocus={restoreFocus}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{creationTitle(model, t)}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0 overflow-auto">
        <FocusModal.Description className="mx-auto grid max-w-xl gap-4 p-6">{t('localization.chooseModelLocale')}
          <Button type="button" variant="secondary" onClick={dismiss}>{t('common.actions.cancel')}</Button>
        </FocusModal.Description>
      </FocusModal.Body>
    </FocusModal.Content>
  </FocusModal>

  return <CreateDocumentForm key={JSON.stringify([id, locale])} model={model} client={client} locale={locale}
    modal={{ title: creationTitle(model, t), dismiss, restoreFocus }}
    onCreated={async document => {
      void refreshEditorialFeed(queryClient)
      refreshMediaQueries(queryClient, !!model.upload)
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', id] })
      const { collectionNavigation } = router.state.location.state
      const origin = collectionNavigation?.model === id ? collectionNavigation : {
        model: id, search: { ...search, locale: selection, stage: 'draft' as const }, originPage: search.page ?? 1,
        anchor: locale,
      }
      await navigate({ to: dashboardRoutes.document, params: { model: id, id: document.id },
        search: { locale: selection, stage: 'draft' }, replace: true, state: { collectionNavigation: origin } })
    }} />
}
