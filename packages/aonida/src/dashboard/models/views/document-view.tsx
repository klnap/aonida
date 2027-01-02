import { PresentationInspector } from '../../components/presentation.js'
import { ViewRegion } from '../view-regions.js'
import { DetailState } from "../view-state.js"
import { ResourceTags } from '../../components/native-tags.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { useModelContributions } from '../../extensions/model-contributions.js'
import { InjectionZone } from '../../extensions/injection-zone.js'
import { Icon } from '../../components/ui/icon.js'
import { dashboardRoutes } from '../../navigation/dashboard-routes.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { isUnavailableResource, modelInPerspective } from '../../workspace/workspace-access.js'
import { usePageActions, WorkspaceMenuActions, WorkspaceMenuItems } from '../../components/workspace-menu-actions.js'
import { DashboardMessageError, message, messageText } from '../../i18n/errors.js'
import type { DashboardMessage } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { IntegrityView } from '@aonida/modules/content/dashboard/integrity-drawer.js'
import type { ImpactResult, IntegrityIssue } from '@aonida/modules/browser'
import { Suspense, useContext, useState, useRef, useCallback, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { StatusBadge } from '../../components/status-badge.js'
import { IconButton } from '../../components/ui/button.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Select } from "../../components/ui/select.js"
import { Tooltip } from '../../components/ui/tooltip.js'
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { Drawer } from '../../components/ui/drawer.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import type { ToastContextAction } from '../../components/dashboard-toast.js'
import { CreateDocumentForm, DocumentEditor } from '../components/model-form.js'
import type { DashboardClient } from '../../api/client.js'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import { DocumentStatus, editorialMenuDensity, getDocumentTitle } from '../components/editorial-components.js'
import { posterTarget } from '../../api/media-state.js'
import { DocumentSkeleton } from '../../components/dashboard-states.js'
import { documentOptions, refreshEditorialFeed, refreshMediaQueries, refreshWorkspaceSearch } from '../../api/dashboard-queries.js'
import type { CollectionNavigation } from '../../api/dashboard-queries.js'
import type { ReactNode } from 'react'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardBootstrap, DashboardDocument, DashboardModel, DashboardPublicationSchedule } from 'aonida/contracts/dashboard'
import { allLocaleOption, readLocaleSearch, resolveLocaleScope } from '../../workspace/locale-scope.js'
import { formatDate, formatFileSize } from '../../components/dashboard-format.js'
import { ErrorPanel, InlineError, NotFound } from '../../components/dashboard-states.js'
import { useBootstrap, useDashboardClient } from '../../api/dashboard-queries.js'
import { LocaleLabel, groupedLocales, localeName } from '../../components/locale-label.js'
import { LocaleFlag } from '../../components/locale-flag.js'
import { Page } from '../../layouts/page.js'
import { ExtensionScope } from '../../extensions/scope.js'
import { RecordNavigator } from '../components/record-navigator.js'
import type { EditorActions } from '../editor-api.js'
import { HierarchyRelatedDocuments, RelatedDocuments } from '../fields/relationship-picker.js'
import { FieldValue } from '../fields/field-value.js'
import type { RelatedDocumentRequest } from '../fields/relationship-picker.js'
type UI = ReactNode

interface FieldHistoryRequest {
  readonly path: string
  readonly localized: boolean
  readonly identity?: readonly string[] | undefined
  readonly nonce: number
  readonly locale?: string | undefined
}
type EditorRestore = <T>(run: (saved: DashboardDocument) => Promise<T>) => Promise<T>
type EditorFieldRestore = (path: readonly string[], locale: string | undefined, value: unknown) => Promise<void>

type EditorFlushRef = { current: (() => Promise<DashboardDocument>) | undefined }


export function DocumentView({ model, id }: { model: string; id: string }) {
  return <ExtensionScope model={model} documentId={id} view="document">
    <Page className="gap-y-3 sm:gap-y-3"><ModelForm model={model} id={id} /></Page>
  </ExtensionScope>
}

export function ModelForm({ model: id, id: documentId }: { model: string; id: string }): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const dashboardClient = useDashboardClient()
  const inspector = useContext(PresentationInspector)
  const search = useSearch({ strict: false })
  const bootstrap = useBootstrap()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  const { activeLocale: locale, selection } = resolveLocaleScope(bootstrap.data, model, inspector?.locale ?? search.locale)
  const stage = inspector ? 'draft' : search.stage ?? 'draft'
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const query = useQuery({ ...documentOptions(dashboardClient, id, documentId, locale, stage, allLocales), enabled: Boolean(model && !model.singleton && modelInPerspective(model, stage) && (model.localization === 'none' || locale || allLocales)) })
  if (!model) return <NotFound title={t('errors.missingModel')} detail={t('errors.unknownModel', { model: id })} />
  if (model.singleton || !modelInPerspective(model, stage)) return <NotFound title={t('errors.pageNotFound')} detail={t('errors.methodUnavailable')} />
  if (model.localization !== 'none' && !locale && !allLocales) return <Text role="status" size="small" className="px-6 py-10 text-center text-ui-fg-subtle">{t('localization.chooseModelLocale')}</Text>
  return <DocumentWorkspace key={JSON.stringify([id, documentId, locale, allLocales, stage])} documentId={documentId} model={model} locale={locale} allLocales={allLocales} localeMetadata={bootstrap.data?.localeMetadata} stage={stage} data={isUnavailableResource(query.error) ? undefined : query.data} isLoading={query.isPending} isRefreshing={query.isFetching && !query.isPending} error={query.error} onRetry={() => void query.refetch()} missingLocale={!query.isPending && query.data?.document === null && model.localization !== 'none'} onDocument={document => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient, !!model.upload); queryClient.setQueryData(['dashboard', 'document', id, documentId, locale, 'draft'], (old: import('aonida/contracts/dashboard').DashboardDocumentResult | undefined) => ({ ...(old ?? { translations: [] }), document })); void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', id] }); void queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', id, documentId] }); if (model.localization !== 'none') void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', id, documentId] }) }} onRefresh={() => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient, !!model.upload); return queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', id, documentId] }) }} />
}

export function SingletonEditor({ model: id }: { model: string }): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const dashboardClient = useDashboardClient()
  const search = useSearch({ strict: false })
  const bootstrap = useBootstrap()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  const { activeLocale: locale, selection } = resolveLocaleScope(bootstrap.data, model, search.locale)
  const stage = search.stage ?? 'draft'
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const query = useQuery({ ...documentOptions(dashboardClient, id, undefined, locale, stage, allLocales), enabled: Boolean(model?.singleton && modelInPerspective(model, stage) && (model.localization === 'none' || locale || allLocales)) })
  if (!model) return <NotFound title={t('errors.missingModel')} detail={t('errors.unknownModel', { model: id })} />
  if (!modelInPerspective(model, stage)) return <NotFound title={t('errors.publishingDisabled')} detail={t('errors.readOnly')} />
  if (!model.singleton) return <NotFound title={t('editor.document.isCollection')} detail={t('editor.document.openCollectionDocument')} />
  if (model.localization !== 'none' && !locale && !allLocales) return <Text role="status" size="small" className="px-6 py-10 text-center text-ui-fg-subtle">{t('localization.chooseModelLocale')}</Text>
  return <DocumentWorkspace key={JSON.stringify([id, locale, allLocales, stage])} model={model} locale={locale} allLocales={allLocales} localeMetadata={bootstrap.data?.localeMetadata} stage={stage} data={isUnavailableResource(query.error) ? undefined : query.data} isLoading={query.isPending} isRefreshing={query.isFetching && !query.isPending} error={query.error} onRetry={() => void query.refetch()} missingLocale={!query.isPending && query.data?.document === null && Boolean(query.data?.workspace || query.data?.translations.length)} singleton onDocument={document => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient); queryClient.setQueryData(['dashboard', 'singleton', id, locale, 'draft'], (old: import('aonida/contracts/dashboard').DashboardDocumentResult | undefined) => ({ ...(old ?? { translations: [] }), document })); if (model.localization !== 'none') void queryClient.invalidateQueries({ queryKey: ['dashboard', 'singleton', id] }) }} onRefresh={() => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient); return queryClient.invalidateQueries({ queryKey: ['dashboard', 'singleton', id] }) }} />
}

function DocumentWorkspace({ documentId, model, locale, localeMetadata, allLocales, stage, data, isLoading, isRefreshing = false, error, onRetry, missingLocale, singleton = false, onDocument, onRefresh, onCloseGuard, onContextLocale }: { documentId?: string; model: DashboardModel; locale?: string | undefined; localeMetadata?: DashboardBootstrap['localeMetadata']; allLocales: boolean; stage: 'draft' | 'published'; data?: import('aonida/contracts/dashboard').DashboardDocumentResult | undefined; isLoading: boolean; isRefreshing?: boolean; error: Error | null; onRetry(): void; missingLocale: boolean; singleton?: boolean; onDocument(document: DashboardDocument): void; onRefresh(): void | Promise<void>; onCloseGuard?: ((guard: () => Promise<boolean>) => void) | undefined; onContextLocale?: (locale: string) => void }): UI {
  const { RemovalImpactDrawer, integrityFieldKey, DocumentHistory, PublicationScheduleModal } = useModelContributions('content')
  const { TreePicker, isHierarchyDescendant, placeHierarchyNode } = useModelContributions('taxonomy')
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const dashboardClient = useDashboardClient()
  const bootstrap = useBootstrap().data
  const actions = dashboardActions(model)
  const mutable = stage === 'draft' && bootstrap?.mutationsAllowed === true && model.access?.update !== false && data?.document?.recordCapabilities?.update !== false
  const writable = mutable && actions.update
  const treeSearch = useSearch({ strict: false })
  const activeTreeLocale = model.hierarchy && model.localization === 'none'
    ? resolveLocaleScope(bootstrap, model, treeSearch.locale).selection : allLocales ? allLocaleOption : locale
  const hierarchyQuery = useQuery({
    queryKey: ['dashboard', 'hierarchy', model.id, activeTreeLocale, stage],
    enabled: model.hierarchy === true && Boolean(documentId),
    queryFn: ({ signal }) => dashboardClient.hierarchy(model.id, { locale: activeTreeLocale, stage }, signal),
  })
  const navigate = useNavigate()
  const router = useRouter()
  const prompt = useDashboardPrompt()
  const toast = useDashboardToast()
  const [related, setRelated] = useState<RelatedDocumentRequest | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [actionError, setActionError] = useState<unknown>()
  const [unpublishImpact, setUnpublishImpact] = useState<ImpactResult>()
  const [scheduleRequest, setScheduleRequest] = useState<{ action: 'publish' | 'unpublish'; window: boolean; existing?: DashboardPublicationSchedule }>()
  const [fieldHistoryRequest, setFieldHistoryRequest] = useState<FieldHistoryRequest>()
  const flushRef = useRef<(() => Promise<DashboardDocument>) | undefined>(undefined)
  const versionRef = useRef<((version: number, document?: DashboardDocument) => void) | undefined>(undefined)
  const registerFlush = useCallback((flush: () => Promise<DashboardDocument>) => { flushRef.current = flush }, [])
  const registerVersion = useCallback((setVersion: (version: number, document?: DashboardDocument) => void) => { versionRef.current = setVersion }, [])
  const restoreRef = useRef<EditorRestore | undefined>(undefined)
  const fieldRestoreRef = useRef<EditorFieldRestore | undefined>(undefined)
  const registerRestore = useCallback((restore: EditorRestore) => { restoreRef.current = restore }, [])
  const registerFieldRestore = useCallback((restore: EditorFieldRestore) => { fieldRestoreRef.current = restore }, [])
  const collectionNavigation = router.state.location.state.collectionNavigation
  const openFieldHistory = useCallback((path: string, localized: boolean, targetLocale?: string, identity?: readonly string[]) => {
    setFieldHistoryRequest({ path, localized, locale: targetLocale, identity, nonce: Date.now() })
  }, [])
  const setStage = (next: 'draft' | 'published'): void => {
    if (singleton) void navigate({ to: dashboardRoutes.model, params: { model: model.id }, search: { locale: allLocales ? allLocaleOption : locale, stage: next } })
    else if (documentId) void navigate({ to: dashboardRoutes.document, params: { model: model.id, id: documentId }, search: { locale: allLocales ? allLocaleOption : locale, stage: next }, state: { collectionNavigation } })
  }
  const workspace = data?.workspace
  const document = data?.document
  const scheduleDocumentId = workspace?.id ?? (model.localization === 'none' ? document?.id : undefined)
  const publicationScheduleQuery = useQuery({
    queryKey: ['dashboard', 'publication-schedules', model.id, scheduleDocumentId],
    queryFn: ({ signal }) => dashboardClient.listPublicationSchedules({ model: model.id, documentId: scheduleDocumentId!, pagination: { limit: 100 } }, signal).then(page => page.results),
    enabled: stage === 'draft' && Boolean(model.publishing && scheduleDocumentId) && (bootstrap?.administrator !== false || bootstrap.permissions?.includes('publication:schedule-manage') === true), refetchInterval: 10000,
  })
  const visiblePublicationSchedules = publicationScheduleQuery.data?.filter(item => !['cancelled', 'completed', 'expired'].includes(item.status)) ?? []
  const cancelPublicationSchedule = async (item: NonNullable<typeof publicationScheduleQuery.data>[number]) => {
    if (!await prompt(t => ({ title: t('publishing.scheduleCancelTitle'), description: t('publishing.scheduleCancelDescription'), confirmText: t('publishing.scheduleCancel'), cancelText: t('common.actions.keep'), variant: 'danger' }))) return
    try { await dashboardClient.cancelPublicationSchedule(item.id, item.version); await publicationScheduleQuery.refetch(); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] }) }
    catch (reason) { setActionError(reason) }
  }
  const retryPublicationSchedule = async (item: NonNullable<typeof publicationScheduleQuery.data>[number]) => {
    try { await dashboardClient.retryPublicationSchedule(item.id, item.version); await publicationScheduleQuery.refetch(); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] }) }
    catch (reason) { setActionError(reason) }
  }
  const openWorkingDocument = async (id: string, targetLocale: string | undefined) => {
    const search = { locale: targetLocale, stage: 'draft' as const }
    if (singleton) {
      const current = await dashboardClient.getSingleton(model.id, targetLocale, undefined, 'draft')
      if (current.document?.id !== id) throw new DashboardMessageError('editor.document.unavailableForOperation')
      await navigate({ to: dashboardRoutes.model, params: { model: model.id }, search })
    } else {
      await navigate({ to: dashboardRoutes.document, params: { model: model.id, id }, search, state: { collectionNavigation } })
    }
  }
  const openLocale = (code: string) => {
    if (onContextLocale) { onContextLocale(code); return }
    const search = { locale: code, stage }
    if (singleton) return navigate({ to: dashboardRoutes.model, params: { model: model.id }, search })
    if (documentId) return navigate({ to: dashboardRoutes.document, params: { model: model.id, id: documentId }, search, state: { collectionNavigation } })
  }
  const refreshLocalization = () => {
    void onRefresh()
    const id = workspace?.id ?? document?.id
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
    if (id) void queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', model.id, id] })
  }
  const unpublishLocale = async (target: string, getVersion: () => number): Promise<number | undefined> => {
    if (!workspace || !mutable || !actions.unpublish) return
    const version = getVersion()
    const impact = await dashboardClient.previewImpact({ model: model.id, id: workspace.id, operation: 'unpublish', locale: target })
    if (impact.status === 'blocked' || impact.status === 'unavailable') { setUnpublishImpact(impact); return }
    assertReviewedImpact(impact, version)

    const name = localeName(target, localeMetadata)
    if (!await prompt(t => ({
      title: t('editor.document.unpublishLocale', { locale: name }), description: t('editor.document.otherPublishedLocales'),
      confirmText: t('publishing.unpublish'), confirmIcon: icons.action.unpublish, cancelText: t('common.actions.cancel'), variant: 'danger',
    }))) return
    getVersion()
    const result = await dashboardClient.lifecycleAction(model.id, workspace.id, 'unpublish', { locale: target, expectedVersion: version, impactToken: impact.token })
    refreshLocalization()
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity'] })
    return result.mutationVersion
  }
  const publish = async (getVersion: () => number, scope?: string): Promise<boolean> => {
    const id = workspace?.id ?? document?.id
    if (!mutable || !actions.publish || !id) return false
    const version = getVersion()
    const savedWorkspace = workspace && (workspace.version === version ? workspace
      : (await (singleton
        ? dashboardClient.getSingleton(model.id, locale, undefined, 'draft', true)
        : dashboardClient.getDocument(model.id, id, locale, undefined, 'draft', true))).workspace)
    if (workspace && (!savedWorkspace || savedWorkspace.id !== id || savedWorkspace.version !== version)) {
      throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'The document changed before publication. Reload the latest version and try again.')
    }
    const target = scope === allLocaleOption ? undefined : scope ?? locale
    const variant = savedWorkspace?.locales.find(item => item.locale === target)
    if (savedWorkspace && scope !== allLocaleOption && !variant?.values) {
      toast.info(message('editor.document.nothingInLocale'))
      return false
    }
    const includeShared = Boolean(savedWorkspace?.hasSharedChanges && (scope === allLocaleOption || variant?.hasLocalizedChanges === false))
    if (scope === allLocaleOption && savedWorkspace && !savedWorkspace.hasSharedChanges &&
      !savedWorkspace.locales.some(item => item.values && (!item.published || item.hasLocalizedChanges || item.hasHierarchyChanges))) {
      toast.info(message('publishing.nothingToPublish'))
      return false
    }
    const impact = await dashboardClient.previewImpact({ model: model.id, id, operation: scope === allLocaleOption ? 'publish-all' : 'publish',
      ...(target ? { locale: target } : {}), includeShared })
    assertReviewedImpact(impact, version)

    if (impact.sharedImpact && !await prompt((t, language) => ({
      title: t('editor.document.sharedPublishTitle'),
      description: t('editor.document.publishSharedImpact', { locales: new Intl.ListFormat(language).format(impact.locales.map(code => localeName(code, localeMetadata))) }),
      confirmText: t('publishing.publish'), confirmIcon: icons.action.publish, cancelText: t('common.actions.cancel'),
    }))) return false

    getVersion()
    let nextVersion: number | undefined
    let publishedCount = 0
    let publishedLocale = target
    if (scope === allLocaleOption) {
      const result = await dashboardClient.publishAll(model.id, id, version, includeShared, impact.token)
      nextVersion = result.version
      publishedCount = result.publishedLocales.length
      publishedLocale = result.publishedLocales.includes(locale ?? '') ? locale : result.publishedLocales[0]
    } else {
      const result = await dashboardClient.lifecycleAction(model.id, id, 'publish', {
        ...(target ? { locale: target } : {}), expectedVersion: version, includeShared, impactToken: impact.token,
      })
      nextVersion = result.mutationVersion ?? result.document?.version
      publishedLocale = result.document?.locale ?? target
      publishedCount = nextVersion !== undefined && nextVersion > version ? 1 : 0
    }
    if (nextVersion !== undefined) versionRef.current?.(nextVersion)
    if (!publishedCount) {
      toast.info(message('publishing.nothingToPublish'))
      return false
    }
    const publishedVersion = nextVersion
    const publicationLocale = publishedLocale
    const hasExactScope = model.localization === 'none' || Boolean(publicationLocale)
    const firstPublication = publishedCount === 1 && hasExactScope && !document?.publishedAt && !savedWorkspace?.locales.some(item => item.published)
      && await isFirstPublication(dashboardClient, model.id, id, version, savedWorkspace, publicationLocale).catch(() => false)
    const publishAction: ToastContextAction | undefined = !hasExactScope ? undefined
      : publishedVersion !== undefined && firstPublication
        ? {
            label: message('publishing.unpublish'),
            success: message('common.status.documentUnpublished'),
            run: async () => {
              const input = { model: model.id, id, ...(publicationLocale ? { locale: publicationLocale } : {}) }
              const review = await dashboardClient.previewImpact({ ...input, operation: 'unpublish' })
              assertReviewedImpact(review, publishedVersion)
              if (!await prompt((t, language) => ({
                title: publicationLocale
                  ? t('editor.document.unpublishLocale', { locale: localeName(publicationLocale, localeMetadata, language) })
                  : t('editor.document.unpublishTitle'),
                description: publicationLocale ? t('editor.document.otherPublishedLocales') : t('editor.document.keepDraftOnUnpublish'),
                confirmText: t('publishing.unpublish'), confirmIcon: icons.action.unpublish, cancelText: t('common.actions.cancel'), variant: 'danger',
              }))) return false
              const result = await dashboardClient.lifecycleAction(model.id, id, 'unpublish', {
                ...(publicationLocale ? { locale: publicationLocale } : {}), expectedVersion: publishedVersion, impactToken: review.token,
              })
              if ((result.mutationVersion ?? publishedVersion) <= publishedVersion) throw new DashboardMessageError('editor.document.unavailableForOperation')
              await refreshToastDocument(queryClient, model.id, id, singleton)
            },
          }
        : {
            label: message('common.actions.viewPublished'),
            run: async () => {
              const result = await (singleton
                ? dashboardClient.getSingleton(model.id, publicationLocale, undefined, 'published')
                : dashboardClient.getDocument(model.id, id, publicationLocale, undefined, 'published'))
              if (result.document?.id !== id) throw new DashboardMessageError('editor.document.unavailableForOperation')
              const search = { ...(publicationLocale ? { locale: publicationLocale } : {}), stage: 'published' as const }
              await (singleton
                ? navigate({ to: dashboardRoutes.model, params: { model: model.id }, search })
                : navigate({ to: dashboardRoutes.document, params: { model: model.id, id }, search }))
            },
          }
    toast.success(publishedCount === 1 ? message('publishing.published') : message('publishing.publishedLocales', { count: publishedCount }),
      publishAction ? { contextAction: publishAction } : undefined)
    await Promise.all([
      onRefresh(),
      refreshWorkspaceSearch(queryClient),
      queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', model.id, id] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', 'revisions', model.id, id] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', 'content-health', model.id] }),
    ])
    return true
  }
  const restore = async (restored: DashboardDocument): Promise<void> => {
    if (!allLocales) onDocument(restored)
    if (restored.version !== undefined) versionRef.current?.(restored.version, restored)
    await onRefresh()
    setResetKey(value => value + 1)
  }
  const selectedVariant = workspace?.locales.find(item => item.locale === locale)
  const displayedDocument: DashboardDocument | null | undefined = workspace && (allLocales || stage === 'draft' || document) ? {
    ...workspace.shared, ...selectedVariant?.values, ...document, id: workspace.id,
    ...(workspace.version !== undefined ? { version: workspace.version } : {}),
    createdAt: document?.createdAt ?? '', updatedAt: document?.updatedAt ?? '',
  } : document
  const canWriteRelated = (id: string, action: 'create' | 'update') => stage === 'draft' && bootstrap?.mutationsAllowed === true &&
    Boolean(bootstrap.models.some(candidate => candidate.id === id && !candidate.singleton && !candidate.upload && dashboardActions(candidate)[action]))
  const canShowHistory = stage === 'draft' && model.access?.revisions !== false && Boolean(model.lifecycle?.revisions && (document || workspace))
  const editor = displayedDocument ? <>
    <ResourceTags key={displayedDocument.id} model={model.id} documentIds={[displayedDocument.id]} locale={locale} />
    <DocumentEditor key={`${model.id}:${displayedDocument.id}:${allLocales ? 'all' : locale ?? ''}:${stage}`}
      model={model} client={dashboardClient} document={displayedDocument} locale={locale} allLocales={allLocales}
      workspace={workspace} resetKey={resetKey} localeMetadata={localeMetadata} coverage={selectedVariant}
      readOnly={stage === 'published'} canEdit={writable} recoveryIdentity={writable ? bootstrap?.recoveryIdentity : undefined}
      preferenceIdentity={bootstrap?.recoveryIdentity} commentsEnabled={bootstrap?.comments} canPublish={mutable && actions.publish && document?.recordCapabilities?.publish !== false}
      onDocument={onDocument} onPublish={publish} onCloseGuard={onCloseGuard}
      onOpenPresentationDocument={(targetModel, targetDocumentId, targetLocale) => {
        if (!bootstrap?.models.some(candidate => candidate.id === targetModel && !candidate.singleton)) return
        void navigate({ to: dashboardRoutes.document, params: { model: targetModel, id: targetDocumentId },
          search: { locale: targetLocale, stage }, state: { collectionNavigation } })
      }}
      onDuplicateDraft={duplicate => {
        void refreshEditorialFeed(queryClient)
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
        const destination = { to: dashboardRoutes.document, params: { model: model.id, id: duplicate.id },
          search: { locale: allLocales ? allLocaleOption : locale, stage: 'draft' as const }, state: { collectionNavigation } }
        toast.success(message('common.status.draftDuplicated'), { contextAction: {
          label: message('common.actions.openDraft'),
          run: () => navigate(destination),
        } })
        return navigate(destination)
      }}
      fieldLinkBase={onCloseGuard && documentId ? router.buildLocation({
        to: dashboardRoutes.document, params: { model: model.id, id: documentId }, search: { stage, locale },
      }).publicHref : undefined}
      onRevisionRestored={async restored => {
        if (restored) await restore(restored)
        else { await onRefresh(); setResetKey(value => value + 1) }
      }}
      onFlushReady={registerFlush} onVersionReady={registerVersion} onRestoreReady={registerRestore} onRestoreFieldReady={registerFieldRestore} onFieldHistory={canShowHistory ? openFieldHistory : undefined}
      assetPreview={model.upload && document ? <AssetPreview writable={writable} model={model} document={document} client={dashboardClient} flush={flushRef}
        onSaved={saved => { onDocument(saved); setResetKey(value => value + 1); void onRefresh() }} /> : undefined}
      titleNavigation={documentId && !onCloseGuard
        ? <RecordNavigator model={model} id={documentId} locale={locale} allLocales={allLocales} stage={stage} /> : undefined}
      renderHistory={busy => canShowHistory && <DocumentHistory disabled={busy} model={model} document={displayedDocument}
          locale={locale} workspace={workspace} metadata={localeMetadata} client={dashboardClient}
          fieldHistoryRequest={fieldHistoryRequest} canMutate={writable}
          canRestoreRevision={actions.restore && model.access?.revisionRestore !== false}
          canManageCheckpoints={writable && bootstrap?.administrator !== false}
          restore={async (revision, restoreLocale, includeShared) => {
            if (!restoreRef.current) throw new DashboardMessageError('editor.document.editorUnavailable')
            await restoreRef.current(async saved => {
              if (saved.version === undefined) throw new DashboardMessageError('editor.document.draftVersionUnavailable')
              const result = await dashboardClient.restoreRevision(model.id, displayedDocument.id, revision.id, {
                ...(restoreLocale ? { locale: restoreLocale } : {}), expectedVersion: saved.version,
                ...(includeShared ? { includeShared: true } : {}),
              })
              if (result.document) await restore(result.document)
              else { await onRefresh(); setResetKey(value => value + 1) }
            })
          }}
          restoreField={async (path, fieldLocale, value) => {
            if (!fieldRestoreRef.current) throw new DashboardMessageError('editor.document.editorUnavailable')
            await fieldRestoreRef.current(path, fieldLocale, value)
          }} />}
      renderOverflow={({ busy, unpublish, review, revealField, copyMissing, duplicateDraft, registerActions }) => <DocumentActions
          model={model} models={bootstrap?.models ?? []} locales={bootstrap?.locales ?? []} document={displayedDocument} locale={locale} client={dashboardClient} disabled={busy}
          savedDocument={document}
          contextual={Boolean(onCloseGuard)} stage={stage} allLocales={allLocales} writable={mutable}
          workspace={workspace} localeMetadata={localeMetadata} onRelated={onCloseGuard ? undefined : request => {
            if (request.kind === 'edit' && !canWriteRelated(request.model, 'update')) return
            setRelated(request)
          }} onReview={review} reviewOnly={!allLocales && !document} onUnpublish={unpublish}
          onCopyMissing={copyMissing} duplicateDraft={duplicateDraft} registerEditorActions={registerActions} onSchedule={(action, window) => setScheduleRequest({ action, window })}
          revealField={issue => {
            const key = integrityFieldKey(issue)
            if (!key) return
            if (allLocales || !issue.locale || issue.locale === locale) { revealField(key); return }
            if (onContextLocale) { onContextLocale(issue.locale); return }
            const search = { stage, locale: issue.locale }
            const hash = `field=${encodeURIComponent(key)}`
            if (singleton) void navigate({ to: dashboardRoutes.model, params: { model: model.id }, search, hash })
            else void navigate({ to: dashboardRoutes.document, params: { model: model.id, id: displayedDocument.id }, search, hash, state: { collectionNavigation } })
          }}
          flush={flushRef} onRefresh={() => void onRefresh()} onError={setActionError} />}
      renderLocalizationValue={(field, value, valueLocale) => <FieldValue field={field} value={value} locale={valueLocale ?? locale} metadata={localeMetadata} />}
      onLocalizationSaved={refreshLocalization} onUnpublishLocale={unpublishLocale} onOpenLocale={openLocale}
      onOpenCreatedTranslation={targetLocale => openWorkingDocument(displayedDocument.id, targetLocale)} />
  </> : missingLocale ? <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-ui-fg-subtle [&>span]:max-w-96 [&>strong]:text-ui-fg-base min-h-56 justify-center rounded-md border border-ui-border-base bg-ui-bg-base"><LocaleFlag flag={locale ? localeMetadata?.[locale]?.flag : null} size={18} /><strong className="font-normal">{t('editor.document.translationMissingTitle', { locale: localeName(locale ?? '', localeMetadata) })}</strong><span>{t('editor.document.noTranslation')}</span>{stage === 'published' && <Button type="button" variant="secondary" onClick={() => setStage('draft')}><Icon icon={icons.content.document} />{t('editor.document.switchToWorking')}</Button>}</div> : singleton && stage === 'draft' && bootstrap?.mutationsAllowed && actions.create ? <CreateDocumentForm model={model} client={dashboardClient} locale={locale} localeMetadata={localeMetadata} singleton onCreated={created => {
    refreshMediaQueries(queryClient, !!model.upload)
    onDocument(created)
    void onRefresh()
    toast.success(message('common.status.documentCreated'), { contextAction: {
      label: message('common.actions.openDocument'),
      run: () => openWorkingDocument(created.id, created.locale ?? locale),
    } })
    void navigate({ to: dashboardRoutes.model, params: { model: model.id }, search: { locale: allLocales ? allLocaleOption : locale, stage: 'draft' } })
  }} /> : <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-ui-fg-subtle [&>span]:max-w-96 [&>strong]:text-ui-fg-base min-h-56 justify-center rounded-md border border-ui-border-base bg-ui-bg-base"><Icon icon={icons.content.file} /><strong className="font-normal">{singleton ? t('editor.document.singletonMissing') : t('editor.document.notFound')}</strong><span>{singleton ? t('editor.document.singletonNotCreated') : stage === 'published' ? t('editor.document.publishedMissing') : t('errors.notFound')}</span>{stage === 'published' && <Button type="button" variant="secondary" onClick={() => setStage('draft')}><Icon icon={icons.content.document} />{t('editor.document.viewWorking')}</Button>}</div>
  const tree = hierarchyQuery.data
  const hierarchyNode = tree?.nodes.find(node => node.id === documentId)
  const editPlacement = writable && !onCloseGuard && (activeTreeLocale !== allLocaleOption || tree?.mode === 'global')
  const updateHierarchy = async (changes: Pick<Parameters<DashboardClient['saveHierarchy']>[1], 'placements'>) => {
    if (!tree || !writable) return
    const snapshot = await dashboardClient.saveHierarchy(model.id, { ...changes, locale: activeTreeLocale, expectedVersion: tree.version })
    queryClient.setQueryData(['dashboard', 'hierarchy', model.id, activeTreeLocale, stage], snapshot)
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'hierarchy', model.id] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'hierarchy-related', model.id] })
  }
  return <DetailState.Provider value={{ model, title: displayedDocument ? getDocumentTitle(model, displayedDocument) ?? model.label : model.label, document: displayedDocument, refresh: onRefresh }}>
    <InjectionZone name="document.before" context={{ model: model.id, documentId: displayedDocument?.id, view: 'document' }} />
    {actionError !== undefined && <Text size="small" className="text-ui-fg-error" role="alert">{messageText(t, actionError)}</Text>}
    {visiblePublicationSchedules.length > 0 && <section aria-labelledby="publication-schedules-heading" className="grid gap-3 border-b border-ui-border-base py-4">
      <Heading id="publication-schedules-heading" level="h2" className="text-sm">{t('publishing.upcomingSchedules')}</Heading>
      <ul className="grid gap-2">{visiblePublicationSchedules.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ui-border-base p-3">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 text-sm"><strong>{t(item.action === 'publish' ? 'publishing.schedulePublish' : 'publishing.scheduleUnpublish')}</strong>
          <StatusBadge>{t(`publishing.scheduleStatus.${item.status}`)}</StatusBadge></div>
          <p className="mt-1 text-xs text-ui-fg-subtle">{new Date(item.startsAt).toLocaleString(undefined, { timeZone: item.timeZone })} · {item.timeZone} · {item.locales.length ? item.locales.join(', ') : t('publishing.allContent')} · {t('publishing.scheduleReviewedVersion', { version: item.expectedVersion })}</p>
          {item.endsAt && <p className="mt-1 text-xs text-ui-fg-subtle">{t('publishing.scheduleEndsAt')}: {new Date(item.endsAt).toLocaleString(undefined, { timeZone: item.timeZone })}</p>}
          {item.failure && <p role="alert" className="mt-1 text-sm text-ui-tag-red-text">{item.failure.message}</p>}
        </div>
        <div className="flex gap-2">{['scheduled', 'active'].includes(item.status) && actions[item.status === 'active' ? 'unpublish' : item.action] && (!item.endsAt || actions.unpublish) && <Button type="button" size="sm" variant="secondary" onClick={() => setScheduleRequest({ action: item.action, window: Boolean(item.endsAt), existing: item })}>{t('publishing.scheduleReschedule')}</Button>}
          {item.status === 'failed' && actions[item.action] && (!item.endsAt || actions.unpublish) && <Button type="button" size="sm" variant="secondary" onClick={() => void retryPublicationSchedule(item)}>{t('publishing.scheduleRetry')}</Button>}
          {item.status === 'scheduled' && <Button type="button" size="sm" variant="secondary" onClick={() => void cancelPublicationSchedule(item)}>{t('publishing.scheduleCancel')}</Button>}</div>
      </li>)}</ul>
    </section>}
    <RelatedDocuments.Provider value={onCloseGuard ? null : {
      canCreate: id => canWriteRelated(id, 'create'),
      canEdit: (id, documentId) => canWriteRelated(id, 'update') && (id !== model.id || documentId !== displayedDocument?.id),
      canPeek: (id, documentId) => id !== model.id || documentId !== displayedDocument?.id,
      open: request => {
        if (request.kind === 'create' && !canWriteRelated(request.model, 'create')) return
        if (request.kind !== 'create' && request.model === model.id && request.id === displayedDocument?.id) return
        if (request.kind === 'edit' && !canWriteRelated(request.model, 'update')) return
        setRelated(request)
      },
    }}>
      {error && !data ? <ViewRegion name="error"><ErrorPanel title={t('editor.document.loadingFailed')} error={error} retrying={isRefreshing} retry={onRetry} /></ViewRegion>
        : isLoading ? <ViewRegion name="loading"><DocumentSkeleton /></ViewRegion> : <>
          {error ? <InlineError error={message('editor.document.refreshFailed')} detail={error} retrying={isRefreshing} retry={onRetry} />
            : isRefreshing && <Text size="xsmall" role="status" className="text-ui-fg-subtle">{t('editor.document.refreshing')}</Text>}
          {editor}
        </>}
    </RelatedDocuments.Provider>
    <InjectionZone name="document.after" context={{ model: model.id, documentId: displayedDocument?.id, view: 'document' }} />
    {tree && hierarchyNode && <section className="grid gap-3 border-t border-ui-border-base py-5">
      <div className="flex items-center justify-between gap-3">
        <Heading level="h2" className="text-sm">{t('hierarchy.details')}</Heading>
        <Icon icon={icons.content.folder} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Text size="small" className="text-ui-fg-subtle">{t('hierarchy.parent')}</Text>
        <Text size="small">{tree.nodes.find(node => node.id === hierarchyNode.parentId)?.title ?? t('hierarchy.root')}</Text>
        {editPlacement && <TreePicker label={t('hierarchy.chooseParent')} triggerLabel={t('hierarchy.chooseParent')} allowRoot
          nodes={tree.nodes.filter(node => node.id !== hierarchyNode.id && !isHierarchyDescendant(tree.nodes, node.id, hierarchyNode.id))}
          value={hierarchyNode.parentId ? [hierarchyNode.parentId] : []}
          onChange={ids => {
            const parentId = ids[0] ?? null
            if (parentId === hierarchyNode.parentId) return
            const rank = tree.nodes.filter(node => node.parentId === parentId).length
            void updateHierarchy({ placements: placeHierarchyNode(tree.nodes, hierarchyNode.id, parentId, rank).map(({ id, parentId, rank }) => ({ id, parentId, rank })) }).catch(setActionError)
          }} />}
      </div>
      {model.path && <div className="flex flex-wrap items-center gap-2 text-sm"><Text size="small" className="text-ui-fg-subtle">{t('hierarchy.path')}</Text><code className="wrap-anywhere">{hierarchyNode.path ?? t('hierarchy.noPath')}</code></div>}
      {tree.nodes.some(node => node.parentId === hierarchyNode.id) && <div className="grid gap-1">
        <Text size="small" className="text-ui-fg-subtle">{t('hierarchy.children')}</Text>
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {tree.nodes.filter(node => node.parentId === hierarchyNode.id).sort((a, b) => a.rank - b.rank)
            .map(node => <li key={node.id}><Link to={dashboardRoutes.document} params={{ model: model.id, id: node.id }}
              search={{ locale: allLocales ? allLocaleOption : locale, stage }} className="inline-flex items-center gap-1.5 text-sm hover:underline">
              <Icon icon={icons.content.folder} />{node.title}
            </Link></li>)}
        </ul>
      </div>}
    </section>}
    {model.hierarchy && documentId && model.inverseRelations?.length && <HierarchyRelatedDocuments model={model} id={documentId} locale={allLocales ? 'all' : locale} stage={stage} />}
    {unpublishImpact && <RemovalImpactDrawer title={t('editor.document.unpublishBlocked')} impact={unpublishImpact} onClose={() => setUnpublishImpact(undefined)} />}
    {related && bootstrap && <RelatedDocumentOverlay key={JSON.stringify([related.model, related.locale, related.kind === 'create' ? null : related.id])}
      request={related} stage={stage} bootstrap={bootstrap} onClose={() => setRelated(null)} />}
    {scheduleRequest && scheduleDocumentId && <PublicationScheduleModal model={model.id} documentId={scheduleDocumentId} version={workspace?.version ?? displayedDocument?.version ?? 0}
      action={scheduleRequest.action} window={scheduleRequest.window} existing={scheduleRequest.existing} availableLocales={workspace?.locales.filter(item => item.values).map(item => item.locale) ?? []}
      publishedLocales={workspace?.locales.filter(item => item.published).map(item => item.locale) ?? []}
      currentLocale={locale} includeSharedDefault={Boolean(workspace?.hasSharedChanges)} onClose={() => setScheduleRequest(undefined)} />}
  </DetailState.Provider>
}

function RelatedDocumentOverlay({ request, stage, bootstrap, onClose }: {
  request: RelatedDocumentRequest; stage: 'draft' | 'published'; bootstrap: DashboardBootstrap; onClose(): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useDashboardToast()
  const [editing, setEditing] = useState(request.kind === 'edit')
  const [peekOpen, setPeekOpen] = useState(request.kind === 'peek')
  const [requestedLocale, setRequestedLocale] = useState(request.locale)
  const switchingToEdit = useRef(false)
  const guard = useRef<(() => Promise<boolean>) | undefined>(undefined)
  const closing = useRef(false)
  const registerGuard = useCallback((check: () => Promise<boolean>) => { guard.current = check }, [])
  const model = bootstrap.models.find(item => item.id === request.model && !item.singleton)
  const locale = resolveLocaleScope(bootstrap, model, requestedLocale).activeLocale
  const applicableLocales = model?.effectiveLocales ?? bootstrap.locales
  const needsLocale = model?.localization !== 'none' && locale === undefined
  const allowedStage = stage === 'draft' || Boolean(model?.publishing)
  const id = request.kind === 'create' ? undefined : request.id
  const query = useQuery({ ...documentOptions(client, request.model, id, locale, stage, false), enabled: Boolean(id && model && allowedStage && !needsLocale) })
  if (!model) return null
  const refresh = (documentId: string) => {
    void refreshEditorialFeed(queryClient)
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id, 'relationship'] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', model.id, documentId] })
    return queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id, documentId] })
  }
  const restore = (event: Event) => {
    event.preventDefault()
    if (request.opener.isConnected) request.opener.focus({ preventScroll: true })
  }
  if (request.kind === 'create') {
    if (stage !== 'draft' || bootstrap.mutationsAllowed !== true || model.upload || !dashboardActions(model).create) return null
    if (needsLocale) return <FocusModal open onOpenChange={open => { if (!open) onClose() }}>
      <FocusModal.Content onCloseAutoFocus={restore}>
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t('editor.creation.namedTitle', { model: model.labels?.singular ?? model.label })}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0 px-6 py-4"><FocusModal.Description className="sr-only">{t('editor.document.relatedEditing')}</FocusModal.Description>
          <RelatedLocalePicker locales={applicableLocales} metadata={bootstrap.localeMetadata} onChange={setRequestedLocale} />
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>
    return <CreateDocumentForm model={model} client={client} locale={locale} localeMetadata={bootstrap.localeMetadata}
      modal={{ title: t('editor.creation.namedTitle', { model: model.labels?.singular ?? model.label }), dismiss: onClose, restoreFocus: restore, contextual: true }}
      onCreated={document => {
        void refreshEditorialFeed(queryClient)
        request.select(document)
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
        onClose()
        toast.success(message('common.status.documentCreated'), { contextAction: {
          label: message('common.actions.openDocument'),
          run: () => navigate({ to: dashboardRoutes.document, params: { model: model.id, id: document.id },
            search: { locale: document.locale ?? locale, stage: 'draft' } }),
        } })
      }} />
  }
  const document = isUnavailableResource(query.error) ? undefined : query.data?.document
  const title = document ? getDocumentTitle(model, document) ?? model.label : model.label
  const canEdit = stage === 'draft' && bootstrap.mutationsAllowed === true && !model.upload &&
    dashboardActions(model).update && document?.recordCapabilities?.update !== false
  const dismiss = async () => {
    if (closing.current) return
    closing.current = true
    try { if (!guard.current || await guard.current()) onClose() }
    finally { closing.current = false }
  }
  const openContextLocale = async (target: string) => {
    const applicableLocales = model.effectiveLocales ?? bootstrap.locales
    if (closing.current || target === locale || !applicableLocales.includes(target)) return
    closing.current = true
    try {
      if (guard.current && !await guard.current()) return
      guard.current = undefined
      setRequestedLocale(target)
    } finally { closing.current = false }
  }
  if (editing && id) return <FocusModal open onOpenChange={open => { if (!open) void dismiss() }}>
    <FocusModal.Content onCloseAutoFocus={restore}>
      <FocusModal.Header>
        <FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('common.actions.edit')}</Heading></FocusModal.Title>
      </FocusModal.Header>
      <FocusModal.Body className="@container min-h-0 px-6 py-4">
        <FocusModal.Description className="sr-only">{t('editor.document.relatedEditing')}</FocusModal.Description>
        {!canEdit ? <Text>{t('editor.document.relatedEditUnavailable')}</Text>
          : needsLocale ? <RelatedLocalePicker locales={applicableLocales} metadata={bootstrap.localeMetadata} onChange={setRequestedLocale} />
          : query.isPending ? <DocumentSkeleton />
          : (query.error && (!query.data || isUnavailableResource(query.error))) ? <ErrorPanel title={t('editor.document.relatedLoadFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />
          : <div className="mx-auto w-full max-w-[920px]">
            {model.localization !== 'none' && locale && <Text size="small" className="text-ui-fg-subtle"><LocaleLabel locale={locale} metadata={bootstrap.localeMetadata} /></Text>}
            <DocumentWorkspace key={locale ?? ''} model={model} documentId={id} locale={locale} localeMetadata={bootstrap.localeMetadata}
              allLocales={false} stage={stage} data={query.data} isLoading={false} isRefreshing={query.isFetching} error={query.error} onRetry={() => void query.refetch()}
              missingLocale={!document && model.localization !== 'none'} onCloseGuard={registerGuard}
              onContextLocale={target => void openContextLocale(target)}
              onDocument={next => {
                if (requestedLocale === request.locale) request.updated?.(next)
                queryClient.setQueryData(documentOptions(client, model.id, id, locale, stage, false).queryKey,
                  (previous: import('aonida/contracts/dashboard').DashboardDocumentResult | undefined) => previous ? { ...previous, document: next } : previous)
                void refresh(id)
              }}
              onRefresh={async () => {
                await refresh(id)
                const saved = queryClient.getQueryData(documentOptions(client, model.id, id, locale, stage, false).queryKey)?.document
                if (saved && requestedLocale === request.locale) request.updated?.(saved)
              }} />
          </div>}
      </FocusModal.Body>
    </FocusModal.Content>
  </FocusModal>
  return <Drawer open={peekOpen} onOpenChange={open => { if (!open && !switchingToEdit.current) onClose() }}>
    <Drawer.Content onCloseAutoFocus={event => {
      if (!switchingToEdit.current) { restore(event); return }
      event.preventDefault()
      switchingToEdit.current = false
      setEditing(true)
    }}>
      <Drawer.Header><Drawer.Title>{title}</Drawer.Title></Drawer.Header>
      <Drawer.Body className="min-h-0">
        <Drawer.Description className="mb-4">{model.label}{locale ? ` · ${localeName(locale, bootstrap.localeMetadata)}` : ''}</Drawer.Description>
        {!allowedStage ? <Text>{t('editor.document.noPublishedView')}</Text> : needsLocale ? <RelatedLocalePicker locales={applicableLocales} metadata={bootstrap.localeMetadata} onChange={setRequestedLocale} />
          : query.error && !document ? <ErrorPanel title={t('editor.document.relatedOpenFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />
          : query.isPending ? <Skeleton className="h-24 w-full" /> : document ? <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {model.publishing && <DocumentStatus status={document.status ?? stage} />}
              <Text size="small" className="text-ui-fg-subtle">{t('editor.document.updatedAt', { date: formatDate(document.updatedAt, i18n.language) })}</Text>
            </div>
            {model.fields.map(field => <FieldValue key={field.path} field={field} value={document[field.name]} />)}
          </> : <Text>{stage === 'published' ? t('editor.document.publishedMissing') : t('editor.document.workingMissing')}</Text>}
      </Drawer.Body>
      {document && id && <Drawer.Footer>{canEdit && <Button type="button" size="sm" disabled={!peekOpen}
        onClick={() => { switchingToEdit.current = true; setPeekOpen(false) }}><Icon icon={icons.action.edit} />{t('editor.document.relatedEditAction')}</Button>}
        <Button nativeButton={false} render={<Link to={dashboardRoutes.document} params={{ model: model.id, id }}
          search={{ stage, locale }}><Icon icon={icons.action.openExternal} />{t('common.actions.openDocument')}</Link>} size="sm" variant="secondary" />
      </Drawer.Footer>}
    </Drawer.Content>
  </Drawer>
}

function RelatedLocalePicker({ locales, metadata, onChange }: {
  locales: readonly string[]; metadata?: DashboardBootstrap['localeMetadata']; onChange(locale: string): void
}): UI {
  const { t } = useTranslation('dashboard')
  return <div className="grid max-w-md gap-2" role="group" aria-label={t('localization.chooseModelLocale')}>
    <Text size="small" className="text-ui-fg-subtle">{t('localization.chooseModelLocale')}</Text>
    <Select value="" onValueChange={onChange}>
      <Select.Trigger aria-label={t('localization.chooseModelLocale')}><Select.Value placeholder={t('localization.language')} /></Select.Trigger>
      <Select.Content>{groupedLocales(locales, metadata).map(code => <Select.Item key={code} value={code}><LocaleLabel locale={code} metadata={metadata} /></Select.Item>)}</Select.Content>
    </Select>
  </div>
}

function AssetPreview({ model, document, client, flush, onSaved, writable }: { writable: boolean; model: DashboardModel; document: DashboardDocument; client: DashboardClient; flush: EditorFlushRef; onSaved(document: DashboardDocument): void }): UI {
  const { AssetUsagePreview, asUsage, MediaPlayer, MediaEditor } = useModelContributions('media')
  const { t, i18n } = useTranslation('dashboard')
  const metadata = useQuery({ queryKey: ['dashboard', 'asset-metadata', model.id, document.id], queryFn: ({ signal }) => client.getAssetMetadata(model.id, document.id, signal) })
  const [editing, setEditing] = useState<DashboardDocument>()
  if (!metadata.data) return metadata.isError ? <Text size="small" className="text-ui-fg-error" role="alert">{t('editor.document.fileUnavailable')}</Text> : <Skeleton className="h-48 w-full" />
  const url = client.assetDeliveryURL(model.id, document.id)
  const posterModel = posterTarget(model.fields)
  const visual = metadata.data.kind === 'image' || metadata.data.kind === 'video'
  const usage = asUsage({
    model: model.id, assetId: document.id, framing: document.framing ?? {},
    alt: typeof document.alt === 'string' ? document.alt : metadata.data.filename,
    ...(metadata.data.kind === 'video' && posterModel && typeof document.poster === 'string' ? {
      poster: { model: posterModel, assetId: document.poster, framing: document.posterFraming ?? {} },
    } : {}),
  })
  const schemaSupportsEditor = model.fields.some(field => field.name === 'framing' && field.type === 'mediaFraming')
  return <Container className="my-4 overflow-hidden [&_img]:mx-auto [&_img]:max-h-[65vh] [&_img]:object-contain [&_video]:mx-auto [&_video]:max-h-[65vh] [&_video]:object-contain [&_audio]:mx-auto [&_audio]:max-w-3xl">
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ui-fg-subtle"><div><strong className="font-normal">{metadata.data.filename}</strong><span>{metadata.data.contentType} · {formatFileSize(metadata.data.size, i18n.language)}{metadata.data.width && metadata.data.height ? ` · ${t('media.pixelDimensions', { width: metadata.data.width, height: metadata.data.height })}` : ''}</span></div>{writable && visual && schemaSupportsEditor && <Button type="button" size="sm" variant="secondary" onClick={() => void (flush.current?.() ?? Promise.resolve(document)).then(setEditing).catch(() => undefined)}><Icon icon={icons.action.edit} />{metadata.data.kind === 'video' ? t('editor.document.editVideo') : t('editor.document.editImage')}</Button>}</div>
    {visual && usage ? <AssetUsagePreview usage={usage} client={client} /> : metadata.data.kind === 'audio' ? <MediaPlayer labels={{ playPause: t('media.player.playPause'), play: t('media.player.play'), pause: t('media.player.pause'), seek: t('media.player.seek'),
      muteUnmute: t('media.player.muteUnmute'), mute: t('media.player.mute'), unmute: t('media.player.unmute'), volume: t('media.player.volume'),
      playbackSpeed: t('media.player.playbackSpeed'), fullscreen: t('media.player.fullscreen'),
      enterFullscreen: t('media.player.enterFullscreen'), exitFullscreen: t('media.player.exitFullscreen') }} media={<audio src={url} preload="metadata" />} /> : <a href={url}>{t('editor.document.downloadFile', { filename: metadata.data.filename })}</a>}
    {writable && editing && <Suspense fallback={null}><MediaEditor model={model} document={editing} metadata={metadata.data} client={client} onClose={() => setEditing(undefined)} onSaved={saved => { setEditing(undefined); onSaved(saved) }} /></Suspense>}
  </Container>
}

function DocumentActions({ model, models, locales, document, savedDocument, locale, client, flush, disabled, workspace, localeMetadata, onReview, onUnpublish,
  onRefresh, onError, revealField, onRelated, onCopyMissing, duplicateDraft, registerEditorActions, onSchedule, contextual, reviewOnly, stage, allLocales, writable }: {
  model: DashboardModel; models: readonly DashboardModel[]; locales: readonly string[]; document: DashboardDocument; locale?: string | undefined; client: DashboardClient; flush: EditorFlushRef
  savedDocument: DashboardDocument | null | undefined
  disabled: boolean; workspace?: LocalizationWorkspace | undefined; localeMetadata?: DashboardBootstrap['localeMetadata']
  onReview?: ((opener: HTMLElement | null) => void) | undefined; onUnpublish(locale: string): Promise<void> | void; onRefresh(): void; onError(message: unknown): void
  revealField(issue: IntegrityIssue): void
  onRelated?: ((request: RelatedDocumentRequest) => void) | undefined
  onCopyMissing?: (() => void) | undefined
  duplicateDraft?: (() => Promise<void>) | undefined
  registerEditorActions?: ((actions: Partial<EditorActions>) => void) | undefined
  onSchedule(action: 'publish' | 'unpublish', window: boolean): void
  contextual: boolean; reviewOnly: boolean; stage: 'draft' | 'published'; allLocales: boolean; writable: boolean
}): UI {
  const { IntegrityDrawer, RemovalImpactDrawer, DocumentJsonModal } = useModelContributions('content')
  const workspaceActions = useContext(WorkspaceMenuActions)?.actions ?? []
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [view, setView] = useState<IntegrityView>()
  const [jsonOpen, setJsonOpen] = useState(false)
  const [blocked, setBlocked] = useState<{ title: DashboardMessage; impact: ImpactResult }>()
  const trigger = useRef<HTMLButtonElement>(null)
  const pendingRelated = useRef<RelatedDocumentRequest | undefined>(undefined)
  const returningToField = useRef(false)
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const actions = dashboardActions(model)
  const mutable = stage === 'draft' && writable && !disabled
  const editable = mutable && actions.update
  const canCreateAnother = mutable && actions.create && !contextual && !reviewOnly && !model.singleton && !model.upload
  const collectionContext = (): { search: CollectionNavigation['search']; state?: CollectionNavigation | undefined } => {
    const stored = router.state.location.state.collectionNavigation
    const selection = readLocaleSearch(router.state.location.search)
    if (stored?.model === model.id) return { search: { ...stored.search, page: stored.originPage, locale: selection }, state: stored }
    return { search: { locale: selection, stage: 'draft' } }
  }
  const saveAndContinue = async () => {
    if (!editable || busy) return
    setBusy(true)
    try {
      if (!await flush.current?.()) return
      toast.success(message('editor.document.savedAndContinue'))
    } catch (error) { onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const saveAndReturn = async () => {
    if (!editable || busy || model.singleton) return
    setBusy(true)
    try {
      if (!await flush.current?.()) return
      const context = collectionContext()
      await navigate({ to: dashboardRoutes.model, params: { model: model.id }, search: context.search, resetScroll: false,
        ...(context.state ? { state: { collectionNavigation: context.state } } : {}) })
    } catch (error) { onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const saveAndCreateAnother = async () => {
    if (!canCreateAnother || busy) return
    setBusy(true)
    try {
      if (!await flush.current?.()) return
      const context = collectionContext()
      const search = { ...context.search, stage: 'draft' as const, ...(allLocales ? { locale: allLocaleOption } : locale ? { locale } : {}) }
      const collectionPath = router.buildLocation({ to: dashboardRoutes.model, params: { model: model.id }, search }).pathname
      const collectionNavigation = context.state ?? { model: model.id, search, originPage: 1, ...(locale ? { anchor: locale } : {}) }
      await navigate({ to: dashboardRoutes.model, params: { model: model.id }, search, resetScroll: false, state: { collectionNavigation } })
      await navigate({ to: dashboardRoutes.create, params: { model: model.id }, search, resetScroll: false,
        state: { collectionCreateFrom: collectionPath, collectionNavigation } })
    } catch (error) { onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const copyDocumentLink = async () => {
    if (!savedDocument) return
    const href = router.buildLocation({ to: dashboardRoutes.document, params: { model: model.id, id: document.id },
      search: { ...(allLocales ? { locale: allLocaleOption } : locale ? { locale } : {}), stage } }).publicHref
    const url = new URL(href, window.location.origin).href
    const copy = async () => {
      if (!navigator.clipboard) throw new DashboardMessageError('editor.document.documentLinkCopyFailed')
      await navigator.clipboard.writeText(url)
    }
    try {
      await copy()
      toast.success(message('editor.document.documentLinkCopied'))
    } catch {
      toast.error(message('editor.document.documentLinkCopyFailed'), { contextAction: {
        label: message('common.actions.retry'), run: copy, success: message('editor.document.documentLinkCopied'),
        error: message('editor.document.documentLinkCopyFailed'),
      } })
    }
  }
  const copyIdentifier = async (value: string) => {
    const copy = async () => {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(value)
    }
    try {
      await copy()
      toast.success(message('developer.inspector.copied'))
    } catch {
      toast.error(message('developer.inspector.copyFailed'), { contextAction: {
        label: message('common.actions.retry'), run: copy,
        success: message('developer.inspector.copied'), error: message('developer.inspector.copyFailed'),
      } })
    }
  }
  const runDuplicate = async (propagate = false) => {
    if (!actions.duplicate || !canCreateAnother || !duplicateDraft || busy) return
    setBusy(true)
    try { await duplicateDraft() }
    catch (error) { if (propagate) throw error; onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const run = async (action: 'unpublish' | 'discard', propagate = false): Promise<void> => {
    if (!mutable || !(action === 'unpublish' ? actions.unpublish : actions.discardDraft) || document.version === undefined || busy) return
    setBusy(true)
    try {
      const latest = await flush.current?.()
      const version = latest?.version ?? document.version
      const impact = action === 'unpublish' ? await client.previewImpact({ model: model.id, id: document.id, operation: 'unpublish', ...(locale ? { locale } : {}) }) : undefined
      if (impact?.status === 'blocked' || impact?.status === 'unavailable') { setBlocked({ title: message('editor.document.unpublishBlocked'), impact }); return }
      if (impact) assertReviewedImpact(impact, version)

      if (!await prompt(t => ({ title: action === 'unpublish' ? t('editor.document.unpublishTitle') : t('editor.document.discardDraftTitle'),
        description: action === 'unpublish' ? t('editor.document.keepDraftOnUnpublish') : t('editor.document.restorePublishedScope'),
        confirmText: action === 'unpublish' ? t('publishing.unpublish') : t('editor.document.discardChangesAction'), confirmIcon: action === 'unpublish' ? icons.action.unpublish : icons.action.discard, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
      const includeShared = action === 'discard' && Boolean(document.hasSharedChanges && await prompt(t => ({ title: t('editor.document.discardSharedTitle'),
        description: t('editor.document.sharedAllLocales'), confirmText: t('editor.document.discardSharedAction'), confirmIcon: icons.action.discard, cancelText: t('editor.document.onlyThisLocale'), variant: 'danger' })))
      const result = await client.lifecycleAction(model.id, document.id, action, { ...(locale ? { locale } : {}), expectedVersion: version,
        ...(includeShared ? { includeShared: true } : {}), ...(impact ? { impactToken: impact.token } : {}) })
      if (result.document) queryClient.setQueryData(['dashboard', 'document', model.id, document.id, locale, 'draft'], result)
      onRefresh()
      if (action === 'unpublish') void refreshWorkspaceSearch(queryClient)
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity'] })
    } catch (error) { if (propagate) throw error; onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const remove = async (translation: boolean, propagate = false): Promise<void> => {
    if (!mutable || !actions.delete || translation && !actions.update || busy) return
    setBusy(true)
    try {
      const latest = await flush.current?.()
      const version = latest?.version ?? document.version
      const impact = translation ? undefined : await client.previewImpact({ model: model.id, id: document.id, operation: 'trash' })
      if (impact?.status === 'blocked' || impact?.status === 'unavailable') { setBlocked({ title: message('trash.moveBlocked'), impact }); return }
      if (impact) assertReviewedImpact(impact, version)

      if (!await prompt(t => ({ title: translation ? t('editor.document.deleteTranslationTitle') : t('trash.moveTitle'),
        description: translation ? t('editor.document.deleteLocaleDescription', { locale: localeName(locale ?? '', localeMetadata) })
          : impact?.locales.length ? t('trash.moveAllTranslationsDescription') : t('trash.moveDescription'),
        confirmText: translation ? t('trash.deleteTranslation') : t('trash.move'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
      const modelId = model.id
      const id = document.id
      const result = !translation && !model.upload && !model.singleton ? await client.moveToTrash(modelId, id, version, impact?.token) : undefined
      const removed = result?.deleted ?? (translation && locale
        ? await client.deleteLocale(modelId, id, locale, version)
        : await client.deleteDocument(modelId, id, version, impact?.token))
      if (!removed) { onError(message('editor.document.unavailableForOperation')); return }
      const origin = router.state.location.state.collectionNavigation
      const selection = readLocaleSearch(router.state.location.search)
      const originSearch = origin?.model === model.id && origin.search.stage === 'draft'
        ? { ...origin.search, page: origin.originPage, locale: selection } : { locale: selection, stage: 'draft' as const }
      const editorialRefresh = refreshEditorialFeed(queryClient)
      await navigate({ to: dashboardRoutes.model, params: { model: model.id }, search: originSearch })
      await Promise.all([
        editorialRefresh,
        refreshWorkspaceSearch(queryClient),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id, document.id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'trash'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'content-health', model.id] }),
      ])
      const receipt = result?.trashReceipt
      const contextAction: ToastContextAction | undefined = receipt ? {
        label: message('common.actions.undo'), success: message('trash.restored'),
        run: async () => {
          const review = await client.previewImpact({ model: receipt.model, id: receipt.id, operation: 'restore' })
          assertReviewedImpact(review, receipt.version)
          if (!await prompt(t => ({
            title: t('trash.restoreTitle'),
            description: t(model.publishing ? 'trash.confirmRestoreDraft' : 'trash.confirmRestore', { document: getDocumentTitle(model, latest ?? document) ?? receipt.id }),
            confirmText: t(model.publishing ? 'trash.restoreDraft' : 'common.actions.restore'), confirmIcon: icons.action.restore, cancelText: t('common.actions.cancel'),
          }))) return false
          if (!await client.restoreTrash({ model: receipt.model, id: receipt.id, trashedAt: receipt.trashedAt,
            ...(receipt.version === undefined ? {} : { expectedVersion: receipt.version }), impactToken: review.token })) {
            throw new DashboardMessageError('trash.unavailable')
          }
          await refreshToastDocument(queryClient, receipt.model, receipt.id)
        },
      } : undefined
      toast.success(message(translation ? 'editor.document.translationDeleted' : 'trash.moved'), contextAction ? { contextAction } : undefined)
    } catch (error) { if (propagate) throw error; onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const canOpenActions = !disabled && !busy && !view && !jsonOpen && !blocked
  const recordCapabilities = document.recordCapabilities
  const inspections = usePageActions([
    ...(onReview ? [{ id: 'document-review', label: 'editor.document.reviewChanges', icon: icons.content.document, enabled: canOpenActions, run: () => onReview(trigger.current) } as const] : []),
    ...(stage === 'draft' && model.publishing ? [{ id: 'document-readiness', label: 'integrity.readiness', icon: icons.navigation.health, enabled: canOpenActions, run: () => setView('readiness') } as const] : []),
    { id: 'document-dependencies', label: 'integrity.dependencies', icon: icons.content.relationship, enabled: canOpenActions, run: () => setView('dependencies') },
    { id: 'document-quality', label: 'integrity.quality', icon: icons.navigation.analytics, enabled: canOpenActions, run: () => setView('quality') },
  ], !contextual && !reviewOnly)
  const reviewActions = inspections.filter(action => action.id === 'document-review' || action.id === 'document-readiness')
  const inspectionActions = inspections.filter(action => !reviewActions.includes(action))
  const canPreviewJson = !contextual && !reviewOnly && Boolean(savedDocument || (allLocales && workspace))
  const publishedLocales = workspace?.locales.filter(variant => variant.published) ?? []
  const canManageDraft = mutable && !reviewOnly
  const canUnpublishLocales = mutable && actions.unpublish && recordCapabilities?.unpublish !== false && allLocales && publishedLocales.length > 0
  const session = useBootstrap().data
  const maySchedule = (permission: string) => session?.administrator !== false || session.permissions?.includes(permission) === true
  const canSchedule = mutable && !reviewOnly && model.publishing && (model.localization === 'none' || Boolean(workspace))
  const schedulePublish = canSchedule && actions.publish && maySchedule('publication:schedule')
  const scheduleUnpublish = canSchedule && actions.unpublish && maySchedule('publication:schedule-unpublish')
  const canUnpublish = actions.unpublish && recordCapabilities?.unpublish !== false && !allLocales
  const canDiscard = actions.discardDraft && (recordCapabilities?.unpublish ?? true) && !allLocales && model.publishing
  const canDeleteTranslation = actions.delete && actions.update && recordCapabilities?.delete !== false && canManageDraft && !allLocales && !contextual && Boolean(locale) && model.localization !== 'none'
  const canMoveToTrash = actions.delete && recordCapabilities?.delete !== false && canManageDraft && !contextual && !model.singleton && !model.upload
  useEffect(() => {
    registerEditorActions?.({
      unpublish: async () => {
        if (!canUnpublish || !canManageDraft || disabled || busy) throw new DashboardMessageError('errors.methodUnavailable')
        await run('unpublish', true)
      },
      discardDraft: async () => {
        if (!canDiscard || !canManageDraft || disabled || busy) throw new DashboardMessageError('errors.methodUnavailable')
        await run('discard', true)
      },
      delete: async () => {
        if (!canMoveToTrash || disabled || busy) throw new DashboardMessageError('errors.methodUnavailable')
        await remove(false, true)
      },
      duplicate: async () => {
        if (!actions.duplicate || !canCreateAnother || !duplicateDraft || !savedDocument || disabled || busy) throw new DashboardMessageError('errors.methodUnavailable')
        await runDuplicate(true)
      },
    })
    return () => registerEditorActions?.({
      unpublish: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
      discardDraft: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
      delete: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
      duplicate: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
    })
  })

  return <>
    <DropdownMenu>
      <Tooltip content={t('editor.document.actions')}>
        <DropdownMenu.Trigger asChild>
          <IconButton ref={trigger} type="button" size="small" variant="ghost" disabled={disabled || busy} aria-label={t('editor.document.actions')}>
            <Icon icon={icons.control.menu} />
          </IconButton>
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Content align="end" className={editorialMenuDensity} onCloseAutoFocus={event => { if (jsonOpen) event.preventDefault() }}>
        {!contextual && !reviewOnly && <>
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.document')}</DropdownMenu.Label>
            {editable && <DropdownMenu.Item disabled={busy} onSelect={() => void saveAndContinue()}><Icon icon={icons.action.save} />{t('editor.document.saveContinue')}</DropdownMenu.Item>}
            {!model.singleton && editable && <DropdownMenu.Item disabled={busy} onSelect={() => void saveAndReturn()}><Icon icon={icons.action.save} />{t('editor.document.saveReturn')}</DropdownMenu.Item>}
            {canCreateAnother && <DropdownMenu.Item disabled={busy} onSelect={() => void saveAndCreateAnother()}><Icon icon={icons.action.save} />{editable ? t('editor.document.saveCreateAnother') : t('common.actions.create')}</DropdownMenu.Item>}
            {duplicateDraft && actions.duplicate && canCreateAnother && savedDocument && <DropdownMenu.Item disabled={busy} onSelect={() => void runDuplicate()}><Icon icon={icons.action.duplicate} />{t('editor.document.duplicateDraft')}</DropdownMenu.Item>}
            {savedDocument && <>
              <DropdownMenu.Item onSelect={() => void copyIdentifier(savedDocument.id)}>{t('editor.document.copyId')}</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => void copyDocumentLink()}><Icon icon={icons.action.copyLink} />{t('editor.document.copyDocumentLink')}</DropdownMenu.Item>
            </>}
            <DropdownMenu.Item onSelect={() => void copyIdentifier(model.id)}>{t('developer.inspector.copyIdentifier', { kind: t('developer.inspector.modelId') })}</DropdownMenu.Item>
          </DropdownMenu.Group>
          {onCopyMissing && <>
            <DropdownMenu.Separator />
            <DropdownMenu.Group><DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.localization')}</DropdownMenu.Label>
              <DropdownMenu.Item disabled={busy} onSelect={onCopyMissing}><Icon icon={icons.action.copy} />{t('localization.copyMissingAction')}</DropdownMenu.Item>
            </DropdownMenu.Group>
          </>}
          <DropdownMenu.Separator />
        </>}
        {!contextual && !reviewOnly && workspaceActions.length > 0 && <>
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.workspace')}</DropdownMenu.Label>
            <WorkspaceMenuItems actions={workspaceActions} />
          </DropdownMenu.Group>
          <DropdownMenu.Separator />
        </>}
        {reviewActions.length > 0 && <>
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.documentReview')}</DropdownMenu.Label>
            <WorkspaceMenuItems actions={reviewActions} />
          </DropdownMenu.Group>
          <DropdownMenu.Separator />
        </>}
        <DropdownMenu.Group>
          <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.inspection')}</DropdownMenu.Label>
          <WorkspaceMenuItems actions={inspectionActions} />
          {canPreviewJson && <DropdownMenu.Item onSelect={() => setJsonOpen(true)}><Icon icon={icons.content.json} />{t('editor.json.open')}</DropdownMenu.Item>}
        </DropdownMenu.Group>
        {(canUnpublishLocales || canManageDraft && (canUnpublish || canDiscard || schedulePublish || scheduleUnpublish)) && <>
          <DropdownMenu.Separator />
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.draftAndPublication')}</DropdownMenu.Label>
            {schedulePublish && <DropdownMenu.Item onSelect={() => onSchedule('publish', false)}><Icon icon={icons.action.publish} />{t('publishing.schedulePublish')}</DropdownMenu.Item>}
            {schedulePublish && scheduleUnpublish && <DropdownMenu.Item onSelect={() => onSchedule('publish', true)}><Icon icon={icons.action.publish} />{t('publishing.scheduleWindow')}</DropdownMenu.Item>}
            {scheduleUnpublish && (publishedLocales.length > 0 || document.status === 'published' || document.status === 'modified') &&
              <DropdownMenu.Item onSelect={() => onSchedule('unpublish', false)}><Icon icon={icons.action.unpublish} />{t('publishing.scheduleUnpublish')}</DropdownMenu.Item>}
            {canUnpublishLocales && <DropdownMenu.SubMenu>
              <DropdownMenu.SubMenuTrigger><Icon icon={icons.action.unpublish} />{t('publishing.unpublish')}</DropdownMenu.SubMenuTrigger>
              <DropdownMenu.SubMenuContent className={`${editorialMenuDensity} max-h-[60vh]`}>
                {publishedLocales.map(variant => <DropdownMenu.Item key={variant.locale} onSelect={() => onUnpublish(variant.locale)}>
                  <LocaleLabel locale={variant.locale} metadata={localeMetadata} />
                </DropdownMenu.Item>)}
              </DropdownMenu.SubMenuContent>
            </DropdownMenu.SubMenu>}
            {canUnpublish && (document.status === 'published' || document.status === 'modified') && <DropdownMenu.Item onSelect={() => void run('unpublish')}><Icon icon={icons.action.unpublish} />{t('publishing.unpublish')}</DropdownMenu.Item>}
            {canDiscard && <DropdownMenu.Item className="text-ui-fg-error" disabled={document.status === 'draft'} onSelect={() => void run('discard')}><Icon icon={icons.action.discard} />{t('editor.document.discardDraft')}</DropdownMenu.Item>}
          </DropdownMenu.Group>
        </>}
        {(canDeleteTranslation || canMoveToTrash) && <>
          <DropdownMenu.Separator />
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.removal')}</DropdownMenu.Label>
            {canDeleteTranslation && <DropdownMenu.Item className="text-ui-fg-error" onSelect={() => void remove(true)}><Icon icon={icons.action.delete} />{t('editor.document.deleteTranslation')}</DropdownMenu.Item>}
            {canMoveToTrash && <DropdownMenu.Item className="text-ui-fg-error" onSelect={() => void remove(false)}><Icon icon={icons.action.delete} />{t('trash.move')}</DropdownMenu.Item>}
          </DropdownMenu.Group>
        </>}
      </DropdownMenu.Content>
    </DropdownMenu>
    {jsonOpen && <DocumentJsonModal document={savedDocument} workspace={allLocales ? workspace : undefined}
      onClose={() => setJsonOpen(false)} onCloseAutoFocus={event => {
        event.preventDefault()
        trigger.current?.focus({ preventScroll: true })
      }} />}
    {blocked && <RemovalImpactDrawer title={messageText(t, blocked.title)} impact={blocked.impact} onClose={() => setBlocked(undefined)} />}
    {view && <IntegrityDrawer key={view} view={view} client={client} model={model} models={models} id={document.id} version={document.version} locale={locale}
      locales={locales} workspace={workspace} allLocales={allLocales} stage={stage} writable={writable} onClose={() => setView(undefined)}
      goToField={issue => { returningToField.current = true; setView(undefined); revealField(issue) }}
      onRelated={onRelated ? (kind, relatedModel, id, code) => {
        if (!trigger.current) return
        pendingRelated.current = { kind, model: relatedModel, id, locale: code, opener: trigger.current }
        setView(undefined)
      } : undefined}
      onAfterClose={event => {
        event.preventDefault()
        const request = pendingRelated.current
        pendingRelated.current = undefined
        if (request) onRelated?.(request)
        else if (!returningToField.current) trigger.current?.focus({ preventScroll: true })
        returningToField.current = false
      }} />}
  </>
}

async function isFirstPublication(client: DashboardClient, model: string, id: string, version: number,
  workspace: LocalizationWorkspace | undefined, targetLocale: string | undefined) {
  const locales = new Set(workspace?.locales.filter(variant => variant.started || variant.values !== null).map(variant => variant.locale))
  const scopes = targetLocale ? [...locales.add(targetLocale)] : [undefined]
  const seenVersions = new Set<number>()
  let foundCreation = false
  for (const locale of scopes) {
    for (let page = 1; ; page++) {
      const revisions = await client.getRevisions(model, id, locale, { mode: 'page', page, limit: 20, total: true })
      for (const revision of revisions.results) {
        if (revision.version > version) continue
        if (revision.operation === 'publish' || revision.operation === 'unpublish') return false
        seenVersions.add(revision.version)
        if (revision.operation === 'create' && revision.version === 1) foundCreation = true
      }
      if (revisions.pagination === false || revisions.pagination.mode !== 'page' || page >= (revisions.pagination.total?.pages ?? page)) break
    }
  }
  // Missing history cannot prove that the document has never been published.
  return foundCreation && seenVersions.size === version
}

async function refreshToastDocument(queryClient: QueryClient, model: string, id: string, singleton = false) {
  await Promise.all([
    refreshEditorialFeed(queryClient),
    refreshWorkspaceSearch(queryClient),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] }),
    queryClient.invalidateQueries({ queryKey: singleton ? ['dashboard', 'singleton', model] : ['dashboard', 'document', model, id] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', model, id] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'revisions', model, id] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'trash'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'content-health', model] }),
  ])
}

function assertReviewedImpact(impact: ImpactResult, version?: number) {
  if (version !== undefined && impact.version !== version) {
    throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'The document changed. Review the current operation impact and try again.')
  }
  if (impact.status === 'blocked' || impact.status === 'unavailable') {
    throw new DashboardRequestError(409, 'PUBLICATION_VALIDATION_ERROR', 'The operation impact could not be evaluated.', impact.issues)
  }
}


