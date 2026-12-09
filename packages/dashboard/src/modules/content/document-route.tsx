import { Icon } from '../../components/ui/icon.js'
import { dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { isUnavailableResource, modelInPerspective } from '../../core/workspace/workspace-access.js'
import { usePageActions, WorkspaceMenuActions, WorkspaceMenuItems } from '../../components/workspace-menu-actions.js'
import { DashboardMessageError, dashboardErrorMessage, message, messageText } from '../../i18n/errors.js'
import type { DashboardMessage } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { IntegrityDrawer, RemovalImpactDrawer, integrityFieldKey } from './integrity-drawer.js'
import type { IntegrityView } from './integrity-drawer.js'
import type { ImpactResult, IntegrityIssue } from '@aonida/backend/browser'
import { lazy, Suspense, useContext, useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { StatusBadge } from '../../components/status-badge.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Select } from "../../components/ui/select.js"
import { Switch } from '../../components/ui/switch.js'
import { Tooltip } from "../../components/ui/tooltip.js"
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { Drawer } from '../../components/ui/drawer.js'
import { RevisionChangeList, RevisionValue, revisionChanges, revisionValue } from './revision-review.js'
import { recoveryField } from './draft-recovery.js'
import { equalContent } from '@aonida/backend/browser'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import type { ToastContextAction } from '../../components/dashboard-toast.js'
import { AssetUsagePreview, asUsage } from '../media/media-preview.js'
import { MediaPlayer } from '@aonida/backend/media/react'
import { CreateDocumentForm, DocumentEditor } from './editor.js'
import type { DashboardClient } from '../../core/api/client.js'
import type { LocalizationWorkspace } from '@aonida/backend/browser'
import { DocumentStatus, editorialMenuDensity, getDocumentTitle, SharedFieldIndicator } from './editorial-components.js'
import { posterTarget } from '../../core/api/media-state.js'
import { DocumentSkeleton } from '../../components/dashboard-states.js'
import { documentOptions, refreshEditorialFeed, refreshMediaQueries, refreshWorkspaceSearch } from '../../core/api/dashboard-queries.js'
import type { CollectionNavigation } from '../../core/api/dashboard-queries.js'
import type { FormEvent, ReactNode } from 'react'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'
import type { DashboardBootstrap, DashboardDocument, DashboardField, DashboardModel, DashboardPublicationSchedule, DashboardRevision } from '@aonida/backend/dashboard-contract'
import { allLocaleOption, readLocaleSearch, resolveLocaleScope } from '../../core/workspace/locale-scope.js'
import { zonedLocalTimeToIso } from '../../core/time/zoned-time.js'
import { displayValue, formatDate, formatFileSize, humanize, isRecord } from '../../components/dashboard-format.js'
import { ErrorPanel, InlineError, NotFound } from '../../components/dashboard-states.js'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import { LocaleFlag } from '../../components/locale-flag.js'
import { Page } from '../../layouts/page.js'
import { TreePicker } from './hierarchy-components.js'
import { isHierarchyDescendant, placeHierarchyNode } from './hierarchy-projection.js'
import { RecordNavigator } from './record-navigator.js'
import { HierarchyRelatedDocuments, RelatedDocuments } from './relationship-picker.js'
import type { RelatedDocumentRequest } from './relationship-picker.js'
import { DocumentJsonModal } from './document-json-modal.js'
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

const RichTextReadOnly = lazy(() => import('./rich-text-readonly.js').then(module => ({ default: module.RichTextReadOnly })))
const MediaEditor = lazy(() => import('../media/media-editor.js').then(module => ({ default: module.MediaEditor })))

export function DocumentRoute(): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const dashboardClient = useDashboardClient()
  const { model: id, id: documentId } = useParams({ from: dashboardRoutes.document })
  const search = useSearch({ from: dashboardRoutes.document })
  const bootstrap = useBootstrap()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  const { activeLocale: locale, selection } = resolveLocaleScope(bootstrap.data, model, search.locale)
  const stage = search.stage ?? 'draft'
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const query = useQuery({ ...documentOptions(dashboardClient, id, documentId, locale, stage, allLocales), enabled: Boolean(model && !model.singleton && modelInPerspective(model, stage) && (model.localization === 'none' || locale || allLocales)) })
  if (!model) return <NotFound title={t('errors.missingModel')} detail={t('errors.unknownModel', { model: id })} />
  if (model.singleton || !modelInPerspective(model, stage)) return <NotFound title={t('errors.pageNotFound')} detail={t('errors.methodUnavailable')} />
  if (model.localization !== 'none' && !locale && !allLocales) return <Page><Text role="status" size="small" className="px-6 py-10 text-center text-muted-foreground">{t('localization.chooseModelLocale')}</Text></Page>
  return <DocumentWorkspace key={JSON.stringify([id, documentId, locale, allLocales, stage])} documentId={documentId} model={model} locale={locale} allLocales={allLocales} localeMetadata={bootstrap.data?.localeMetadata} stage={stage} data={isUnavailableResource(query.error) ? undefined : query.data} isLoading={query.isPending} isRefreshing={query.isFetching && !query.isPending} error={query.error} onRetry={() => void query.refetch()} missingLocale={!query.isPending && query.data?.document === null && model.localization !== 'none'} onDocument={document => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient, !!model.upload); queryClient.setQueryData(['dashboard', 'document', id, documentId, locale, 'draft'], (old: import('@aonida/backend/dashboard-contract').DashboardDocumentResult | undefined) => ({ ...(old ?? { translations: [] }), document })); void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', id] }); void queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', id, documentId] }); if (model.localization !== 'none') void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', id, documentId] }) }} onRefresh={() => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient, !!model.upload); return queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', id, documentId] }) }} />
}

export function SingletonRoute(): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const dashboardClient = useDashboardClient()
  const { model: id } = useParams({ from: dashboardRoutes.model })
  const search = useSearch({ from: dashboardRoutes.model })
  const bootstrap = useBootstrap()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  const { activeLocale: locale, selection } = resolveLocaleScope(bootstrap.data, model, search.locale)
  const stage = search.stage ?? 'draft'
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const query = useQuery({ ...documentOptions(dashboardClient, id, undefined, locale, stage, allLocales), enabled: Boolean(model?.singleton && modelInPerspective(model, stage) && (model.localization === 'none' || locale || allLocales)) })
  if (!model) return <NotFound title={t('errors.missingModel')} detail={t('errors.unknownModel', { model: id })} />
  if (!modelInPerspective(model, stage)) return <NotFound title={t('errors.publishingDisabled')} detail={t('errors.readOnly')} />
  if (!model.singleton) return <NotFound title={t('editor.document.isCollection')} detail={t('editor.document.openCollectionDocument')} />
  if (model.localization !== 'none' && !locale && !allLocales) return <Page><Text role="status" size="small" className="px-6 py-10 text-center text-muted-foreground">{t('localization.chooseModelLocale')}</Text></Page>
  return <DocumentWorkspace key={JSON.stringify([id, locale, allLocales, stage])} model={model} locale={locale} allLocales={allLocales} localeMetadata={bootstrap.data?.localeMetadata} stage={stage} data={isUnavailableResource(query.error) ? undefined : query.data} isLoading={query.isPending} isRefreshing={query.isFetching && !query.isPending} error={query.error} onRetry={() => void query.refetch()} missingLocale={!query.isPending && query.data?.document === null && Boolean(query.data?.workspace || query.data?.translations.length)} singleton onDocument={document => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient); queryClient.setQueryData(['dashboard', 'singleton', id, locale, 'draft'], (old: import('@aonida/backend/dashboard-contract').DashboardDocumentResult | undefined) => ({ ...(old ?? { translations: [] }), document })); if (model.localization !== 'none') void queryClient.invalidateQueries({ queryKey: ['dashboard', 'singleton', id] }) }} onRefresh={() => { void refreshEditorialFeed(queryClient); refreshMediaQueries(queryClient); return queryClient.invalidateQueries({ queryKey: ['dashboard', 'singleton', id] }) }} />
}

function DocumentWorkspace({ documentId, model, locale, localeMetadata, allLocales, stage, data, isLoading, isRefreshing = false, error, onRetry, missingLocale, singleton = false, onDocument, onRefresh, onCloseGuard, onContextLocale }: { documentId?: string; model: DashboardModel; locale?: string | undefined; localeMetadata?: DashboardBootstrap['localeMetadata']; allLocales: boolean; stage: 'draft' | 'published'; data?: import('@aonida/backend/dashboard-contract').DashboardDocumentResult | undefined; isLoading: boolean; isRefreshing?: boolean; error: Error | null; onRetry(): void; missingLocale: boolean; singleton?: boolean; onDocument(document: DashboardDocument): void; onRefresh(): void | Promise<void>; onCloseGuard?: ((guard: () => Promise<boolean>) => void) | undefined; onContextLocale?: (locale: string) => void }): UI {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const dashboardClient = useDashboardClient()
  const bootstrap = useBootstrap().data
  const writable = stage === 'draft' && bootstrap?.mutationsAllowed === true && (data?.document?.recordCapabilities?.update ?? model.access?.update !== false)
  const hierarchyQuery = useQuery({
    queryKey: ['dashboard', 'hierarchy', model.id, allLocales ? 'all' : locale, stage],
    enabled: model.hierarchy === true && Boolean(documentId),
    queryFn: ({ signal }) => dashboardClient.hierarchy(model.id, { locale: allLocales ? 'all' : locale, stage }, signal),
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
  const publicationScheduleQuery = useQuery({
    queryKey: ['dashboard', 'publication-schedules', model.id, workspace?.id],
    queryFn: ({ signal }) => dashboardClient.listPublicationSchedules({ model: model.id, documentId: workspace!.id, limit: 100 }, signal),
    enabled: stage === 'draft' && Boolean(model.publishing && workspace), refetchInterval: 10000,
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
    if (!workspace || !writable) return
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
    if (stage !== 'draft' || !id) return false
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
  const canShowHistory = stage === 'draft' && Boolean(document || workspace && model.publishing)
  const editor = displayedDocument ? <>
    <DocumentEditor key={`${model.id}:${displayedDocument.id}:${allLocales ? 'all' : locale ?? ''}:${stage}`}
      model={model} client={dashboardClient} document={displayedDocument} locale={locale} allLocales={allLocales}
      workspace={workspace} resetKey={resetKey} localeMetadata={localeMetadata} coverage={selectedVariant}
      readOnly={stage === 'published'} canEdit={writable} recoveryIdentity={writable ? bootstrap?.recoveryIdentity : undefined}
      preferenceIdentity={bootstrap?.recoveryIdentity} commentsEnabled={bootstrap?.comments} canPublish={writable && (document?.recordCapabilities?.publish ?? model.access?.publication !== false)}
      onDocument={onDocument} onPublish={publish} onCloseGuard={onCloseGuard}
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
      onFlushReady={registerFlush} onVersionReady={registerVersion} onRestoreReady={registerRestore} onRestoreFieldReady={registerFieldRestore} onFieldHistory={canShowHistory ? openFieldHistory : undefined}
      assetPreview={model.upload && document ? <AssetPreview writable={writable} model={model} document={document} client={dashboardClient} flush={flushRef}
        onSaved={saved => { onDocument(saved); setResetKey(value => value + 1); void onRefresh() }} /> : undefined}
      titleNavigation={documentId && !onCloseGuard
        ? <RecordNavigator model={model} id={documentId} locale={locale} allLocales={allLocales} stage={stage} /> : undefined}
      renderHistory={busy => canShowHistory && <DocumentHistory disabled={busy} model={model} document={displayedDocument}
          locale={locale} workspace={workspace} metadata={localeMetadata} client={dashboardClient}
          fieldHistoryRequest={fieldHistoryRequest} canMutate={writable}
          canRestoreRevision={model.access?.revisionRestore !== false}
          canManageCheckpoints={bootstrap?.administrator !== false}
          restore={async (revision, restoreLocale) => {
            if (!restoreRef.current) throw new DashboardMessageError('editor.document.editorUnavailable')
            await restoreRef.current(async saved => {
              if (saved.version === undefined) throw new DashboardMessageError('editor.document.draftVersionUnavailable')
              const result = await dashboardClient.restoreRevision(model.id, displayedDocument.id, revision.id, {
                ...(restoreLocale ? { locale: restoreLocale } : {}), expectedVersion: saved.version,
                ...(revision.scope === 'shared' ? { includeShared: true } : {}),
              })
              if (result.document) await restore(result.document)
              else { await onRefresh(); setResetKey(value => value + 1) }
            })
          }}
          restoreField={async (path, fieldLocale, value) => {
            if (!fieldRestoreRef.current) throw new DashboardMessageError('editor.document.editorUnavailable')
            await fieldRestoreRef.current(path, fieldLocale, value)
          }} />}
      renderOverflow={({ busy, unpublish, review, revealField, copyMissing, duplicateDraft }) => <DocumentActions
          model={model} models={bootstrap?.models ?? []} locales={bootstrap?.locales ?? []} document={displayedDocument} locale={locale} client={dashboardClient} disabled={busy}
          savedDocument={document}
          contextual={Boolean(onCloseGuard)} stage={stage} allLocales={allLocales} writable={bootstrap?.mutationsAllowed === true && model.access?.update !== false}
          workspace={workspace} localeMetadata={localeMetadata} onRelated={onCloseGuard ? undefined : request => {
            if (request.kind === 'edit' && (stage !== 'draft' || bootstrap?.mutationsAllowed !== true)) return
            setRelated(request)
          }} onReview={review} reviewOnly={!allLocales && !document} onUnpublish={unpublish}
          onCopyMissing={copyMissing} duplicateDraft={duplicateDraft} onSchedule={(action, window) => setScheduleRequest({ action, window })}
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
  </> : missingLocale ? <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-muted-foreground [&>span]:max-w-96 [&>strong]:text-foreground min-h-56 justify-center rounded-md border border-border bg-background"><LocaleFlag flag={locale ? localeMetadata?.[locale]?.flag : null} size={18} /><strong className="font-normal">{t('editor.document.translationMissingTitle', { locale: localeName(locale ?? '', localeMetadata) })}</strong><span>{t('editor.document.noTranslation')}</span>{stage === 'published' && <Button variant="secondary" onClick={() => setStage('draft')}><Icon icon={icons.content.document} />{t('editor.document.switchToWorking')}</Button>}</div> : singleton && writable ? <CreateDocumentForm model={model} client={dashboardClient} locale={locale} localeMetadata={localeMetadata} singleton onCreated={created => {
    refreshMediaQueries(queryClient, !!model.upload)
    onDocument(created)
    void onRefresh()
    toast.success(message('common.status.documentCreated'), { contextAction: {
      label: message('common.actions.openDocument'),
      run: () => openWorkingDocument(created.id, created.locale ?? locale),
    } })
    void navigate({ to: dashboardRoutes.model, params: { model: model.id }, search: { locale: allLocales ? allLocaleOption : locale, stage: 'draft' } })
  }} /> : <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-muted-foreground [&>span]:max-w-96 [&>strong]:text-foreground min-h-56 justify-center rounded-md border border-border bg-background"><Icon icon={icons.content.file} /><strong className="font-normal">{singleton ? t('editor.document.singletonMissing') : t('editor.document.notFound')}</strong><span>{singleton ? t('editor.document.singletonNotCreated') : stage === 'published' ? t('editor.document.publishedMissing') : t('errors.notFound')}</span>{stage === 'published' && <Button variant="secondary" onClick={() => setStage('draft')}><Icon icon={icons.content.document} />{t('editor.document.viewWorking')}</Button>}</div>
  const canWriteRelated = (id: string) => stage === 'draft' && bootstrap?.mutationsAllowed === true &&
    Boolean(bootstrap.models.some(candidate => candidate.id === id && !candidate.singleton && !candidate.upload))
  const tree = hierarchyQuery.data
  const hierarchyNode = tree?.nodes.find(node => node.id === documentId)
  const activeTreeLocale = allLocales ? 'all' : locale
  const editPlacement = writable && !onCloseGuard && (!allLocales || tree?.mode === 'global')
  const updateHierarchy = async (changes: Pick<Parameters<DashboardClient['saveHierarchy']>[1], 'placements'>) => {
    if (!tree || !writable) return
    const snapshot = await dashboardClient.saveHierarchy(model.id, { ...changes, locale: activeTreeLocale, expectedVersion: tree.version })
    queryClient.setQueryData(['dashboard', 'hierarchy', model.id, activeTreeLocale, stage], snapshot)
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'hierarchy', model.id] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
    void queryClient.invalidateQueries({ queryKey: ['dashboard', 'hierarchy-related', model.id] })
  }
  return <Page>
    {actionError !== undefined && <Text size="small" className="text-destructive" role="alert">{messageText(t, actionError)}</Text>}
    {visiblePublicationSchedules.length > 0 && <section aria-labelledby="publication-schedules-heading" className="grid gap-3 border-b border-border py-4">
      <Heading id="publication-schedules-heading" level="h2" className="text-sm">{t('publishing.upcomingSchedules')}</Heading>
      <ul className="grid gap-2">{visiblePublicationSchedules.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 text-sm"><strong>{t(item.action === 'publish' ? 'publishing.schedulePublish' : 'publishing.scheduleUnpublish')}</strong>
          <StatusBadge>{t(`publishing.scheduleStatus.${item.status}`)}</StatusBadge></div>
          <p className="mt-1 text-xs text-muted-foreground">{new Date(item.startsAt).toLocaleString(undefined, { timeZone: item.timeZone })} · {item.timeZone} · {item.locales.length ? item.locales.join(', ') : t('publishing.allContent')} · {t('publishing.scheduleReviewedVersion', { version: item.expectedVersion })}</p>
          {item.endsAt && <p className="mt-1 text-xs text-muted-foreground">{t('publishing.scheduleEndsAt')}: {new Date(item.endsAt).toLocaleString(undefined, { timeZone: item.timeZone })}</p>}
          {item.failure && <p role="alert" className="mt-1 text-sm text-danger">{item.failure.message}</p>}
        </div>
        <div className="flex gap-2">{['scheduled', 'active'].includes(item.status) && <Button size="sm" variant="outline" onClick={() => setScheduleRequest({ action: item.action, window: Boolean(item.endsAt), existing: item })}>{t('publishing.scheduleReschedule')}</Button>}
          {item.status === 'failed' && <Button size="sm" variant="outline" onClick={() => void retryPublicationSchedule(item)}>{t('publishing.scheduleRetry')}</Button>}
          {item.status === 'scheduled' && <Button size="sm" variant="outline" onClick={() => void cancelPublicationSchedule(item)}>{t('publishing.scheduleCancel')}</Button>}</div>
      </li>)}</ul>
    </section>}
    <RelatedDocuments.Provider value={onCloseGuard ? null : {
      canCreate: canWriteRelated,
      canEdit: (id, documentId) => canWriteRelated(id) && (id !== model.id || documentId !== displayedDocument?.id),
      canPeek: (id, documentId) => id !== model.id || documentId !== displayedDocument?.id,
      open: request => {
        if (request.kind === 'create' && !canWriteRelated(request.model)) return
        if (request.kind !== 'create' && request.model === model.id && request.id === displayedDocument?.id) return
        if (request.kind === 'edit' && !canWriteRelated(request.model)) return
        setRelated(request)
      },
    }}>
      {error && !data ? <ErrorPanel title={t('editor.document.loadingFailed')} error={error} retrying={isRefreshing} retry={onRetry} />
        : isLoading ? <DocumentSkeleton /> : <>
          {error ? <InlineError error={message('editor.document.refreshFailed')} detail={error} retrying={isRefreshing} retry={onRetry} />
            : isRefreshing && <Text size="xsmall" role="status" className="text-muted-foreground">{t('editor.document.refreshing')}</Text>}
          {editor}
        </>}
    </RelatedDocuments.Provider>
    {tree && hierarchyNode && <section className="grid gap-3 border-t border-border py-5">
      <div className="flex items-center justify-between gap-3">
        <Heading level="h2" className="text-sm">{t('hierarchy.details')}</Heading>
        <Icon icon={icons.content.folder} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Text size="small" className="text-muted-foreground">{t('hierarchy.parent')}</Text>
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
      {model.path && <div className="flex flex-wrap items-center gap-2 text-sm"><Text size="small" className="text-muted-foreground">{t('hierarchy.path')}</Text><code className="wrap-anywhere">{hierarchyNode.path ?? t('hierarchy.noPath')}</code></div>}
      {tree.nodes.some(node => node.parentId === hierarchyNode.id) && <div className="grid gap-1">
        <Text size="small" className="text-muted-foreground">{t('hierarchy.children')}</Text>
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
    {scheduleRequest && workspace && <PublicationScheduleModal model={model.id} documentId={workspace.id} version={workspace.version ?? displayedDocument?.version ?? 0}
      action={scheduleRequest.action} window={scheduleRequest.window} existing={scheduleRequest.existing} availableLocales={workspace.locales.filter(item => item.values).map(item => item.locale)}
      publishedLocales={workspace.locales.filter(item => item.published).map(item => item.locale)}
      currentLocale={locale} includeSharedDefault={Boolean(workspace.hasSharedChanges)} onClose={() => setScheduleRequest(undefined)} />}
  </Page>
}

function PublicationScheduleModal({ model, documentId, version, action, window, existing, availableLocales, publishedLocales, currentLocale, includeSharedDefault, onClose }: {
  model: string; documentId: string; version: number; action: 'publish' | 'unpublish'; window: boolean
  existing?: DashboardPublicationSchedule | undefined
  availableLocales: readonly string[]; publishedLocales: readonly string[]; currentLocale?: string | undefined; includeSharedDefault: boolean; onClose(): void
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const projectTimeZone = useBootstrap().data?.project.defaultSchedulingTimeZone
  const choices = existing?.locales ?? (action === 'publish' ? availableLocales : publishedLocales)
  const [timeZone, setTimeZone] = useState(existing?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC')
  useEffect(() => { if (!existing && projectTimeZone) setTimeZone(projectTimeZone) }, [existing, projectTimeZone])
  const [windowEnabled, setWindowEnabled] = useState(window)
  const [selected, setSelected] = useState<readonly string[]>(existing?.locales ?? (currentLocale && choices.includes(currentLocale) ? [currentLocale] : choices.slice(0, 1)))
  const [when, setWhen] = useState(() => existing ? zonedDateTimeValue(new Date(existing.startsAt), existing.timeZone) : zonedDateTimeValue(new Date(Date.now() + 5 * 60_000), timeZone))
  const [ends, setEnds] = useState(() => existing?.endsAt ? zonedDateTimeValue(new Date(existing.endsAt), existing.timeZone) : '')
  const [includeShared, setIncludeShared] = useState(existing?.includeShared ?? includeSharedDefault)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const timeZones = useMemo((): string[] => {
    const values = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC']
    return [...new Set([timeZone, ...values])].sort((a, b) => a.localeCompare(b))
  }, [timeZone])
  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError(undefined)
    try {
      if (choices.length && !selected.length) throw new DashboardMessageError('publishing.scheduleChooseLocale')
      const startsAt = zonedLocalTimeToIso(when, timeZone)
      const endsAt = windowEnabled ? zonedLocalTimeToIso(ends, timeZone) : undefined
      if ((!existing || existing.status === 'scheduled') && Date.parse(startsAt) <= Date.now() || endsAt && Date.parse(endsAt) <= Math.max(Date.now(), Date.parse(startsAt))) throw new DashboardMessageError('publishing.scheduleTimesInvalid')
      if (existing) {
        await client.updatePublicationSchedule(existing.id, { expectedVersion: existing.version,
          ...(existing.status === 'scheduled' ? { startsAt } : {}), ...(endsAt ? { endsAt } : existing.endsAt ? { endsAt: null } : {}) })
        await queryClient.invalidateQueries({ queryKey: ['dashboard', 'publication-schedules'] })
        await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
        onClose()
        return
      }
      const scopes: readonly (string | undefined)[] = choices.length ? selected : [undefined]
      const impactTokens = await Promise.all(scopes.map(async (locale, index) => {
        const impact = await client.previewImpact({ model, id: documentId, operation: action, ...(locale ? { locale } : {}), ...(action === 'publish' ? { includeShared: includeShared && index === 0 } : {}) })
        if (impact.status === 'blocked' || impact.status === 'unavailable') throw new DashboardMessageError('publishing.scheduleImpactBlocked')
        return { ...(locale ? { locale } : {}), token: impact.token }
      }))
      await client.createPublicationSchedule(model, documentId, {
        action, locales: scopes.filter((locale): locale is string => locale !== undefined), startsAt, ...(endsAt ? { endsAt } : {}), timeZone,
        expectedVersion: version, includeShared: action === 'publish' && includeShared, impactTokens,
      })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'publication-schedules'] })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
      onClose()
    } catch (reason) { setError(dashboardErrorMessage(t, reason)) }
    finally { setBusy(false) }
  }
  const toggleLocale = (locale: string, checked: boolean) => setSelected(current => checked ? [...new Set([...current, locale])] : current.filter(item => item !== locale))
  return <FocusModal open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <FocusModal.Content>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t(existing ? 'publishing.scheduleReschedule' : window ? 'publishing.scheduleWindow' : action === 'publish' ? 'publishing.schedulePublish' : 'publishing.scheduleUnpublish')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0 px-6 py-4">
        <form id="publication-schedule-form" onSubmit={event => void submit(event)} className="grid gap-5">
          <FocusModal.Description className="text-muted-foreground">{t('publishing.scheduleReviewedVersion', { version: existing?.expectedVersion ?? version })}</FocusModal.Description>
          <p className="text-sm text-muted-foreground">{t('publishing.scheduleTimeNote')}</p>
          <label className="grid gap-2 text-sm">{t('publishing.scheduleTimeZone')}<Select value={timeZone} disabled={Boolean(existing)} onValueChange={value => { if (value) setTimeZone(value) }}>
            <Select.Trigger aria-label={t('publishing.scheduleTimeZone')}><Select.Value /></Select.Trigger><Select.Content>{timeZones.map(zone => <Select.Item key={zone} value={zone}>{zone}</Select.Item>)}</Select.Content>
          </Select></label>
          <label className="grid gap-2 text-sm">{t('publishing.scheduleStartsAt')}<Input type="datetime-local" required disabled={existing?.status === 'active'} value={when} onChange={event => setWhen(event.target.value)} /></label>
          {existing && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={windowEnabled} onChange={event => setWindowEnabled(event.target.checked)} />{t('publishing.scheduleWindowEnabled')}</label>}
          {windowEnabled && <label className="grid gap-2 text-sm">{t('publishing.scheduleEndsAt')}<Input type="datetime-local" required value={ends} onChange={event => setEnds(event.target.value)} /></label>}
          {choices.length > 0 && <fieldset className="grid gap-2"><legend className="text-sm font-medium">{t('publishing.scheduleLocales')}</legend>{choices.map(locale => <label key={locale} className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={Boolean(existing)} checked={selected.includes(locale)} onChange={event => toggleLocale(locale, event.target.checked)} />{localeName(locale)}
          </label>)}</fieldset>}
          {action === 'publish' && <label className="flex items-start gap-2 text-sm"><input type="checkbox" disabled={Boolean(existing)} checked={includeShared} onChange={event => setIncludeShared(event.target.checked)} />
            <span>{t('publishing.scheduleShared')}</span></label>}
          <p className="text-sm text-muted-foreground">{t('publishing.scheduleLocaleSnapshot')}</p>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </form>
      </FocusModal.Body>
      <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary" disabled={busy}>{t('common.actions.cancel')}</Button></FocusModal.Close>
        <Button type="submit" form="publication-schedule-form" loading={busy}>{t('publishing.scheduleConfirm')}</Button></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}

function zonedDateTimeValue(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant)
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === name)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`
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
    if (stage !== 'draft' || bootstrap.mutationsAllowed !== true || model.upload) return null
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
  const canEdit = stage === 'draft' && bootstrap.mutationsAllowed === true && !model.upload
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
            {model.localization !== 'none' && locale && <Text size="small" className="text-muted-foreground"><LocaleLabel locale={locale} metadata={bootstrap.localeMetadata} /></Text>}
            <DocumentWorkspace key={locale ?? ''} model={model} documentId={id} locale={locale} localeMetadata={bootstrap.localeMetadata}
              allLocales={false} stage={stage} data={query.data} isLoading={false} isRefreshing={query.isFetching} error={query.error} onRetry={() => void query.refetch()}
              missingLocale={!document && model.localization !== 'none'} onCloseGuard={registerGuard}
              onContextLocale={target => void openContextLocale(target)}
              onDocument={next => {
                if (requestedLocale === request.locale) request.updated?.(next)
                queryClient.setQueryData(documentOptions(client, model.id, id, locale, stage, false).queryKey,
                  (previous: import('@aonida/backend/dashboard-contract').DashboardDocumentResult | undefined) => previous ? { ...previous, document: next } : previous)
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
              <Text size="small" className="text-muted-foreground">{t('editor.document.updatedAt', { date: formatDate(document.updatedAt, i18n.language) })}</Text>
            </div>
            {model.fields.map(field => <FieldValue key={field.path} field={field} value={document[field.name]} />)}
          </> : <Text>{stage === 'published' ? t('editor.document.publishedMissing') : t('editor.document.workingMissing')}</Text>}
      </Drawer.Body>
      {document && id && <Drawer.Footer>{canEdit && <Button type="button" size="sm" disabled={!peekOpen}
        onClick={() => { switchingToEdit.current = true; setPeekOpen(false) }}><Icon icon={icons.action.edit} />{t('editor.document.relatedEditAction')}</Button>}
        <Button nativeButton={false} render={<Link to={dashboardRoutes.document} params={{ model: model.id, id }}
          search={{ stage, locale }} />} size="sm" variant="secondary"><Icon icon={icons.action.openExternal} />{t('common.actions.openDocument')}</Button>
      </Drawer.Footer>}
    </Drawer.Content>
  </Drawer>
}

function RelatedLocalePicker({ locales, metadata, onChange }: {
  locales: readonly string[]; metadata?: DashboardBootstrap['localeMetadata']; onChange(locale: string): void
}): UI {
  const { t } = useTranslation('dashboard')
  return <div className="grid max-w-md gap-2" role="group" aria-label={t('localization.chooseModelLocale')}>
    <Text size="small" className="text-muted-foreground">{t('localization.chooseModelLocale')}</Text>
    <Select value="" onValueChange={onChange}>
      <Select.Trigger aria-label={t('localization.chooseModelLocale')}><Select.Value placeholder={t('localization.language')} /></Select.Trigger>
      <Select.Content>{locales.map(code => <Select.Item key={code} value={code}><LocaleLabel locale={code} metadata={metadata} /></Select.Item>)}</Select.Content>
    </Select>
  </div>
}

function AssetPreview({ model, document, client, flush, onSaved, writable }: { writable: boolean; model: DashboardModel; document: DashboardDocument; client: DashboardClient; flush: EditorFlushRef; onSaved(document: DashboardDocument): void }): UI {
  const { t, i18n } = useTranslation('dashboard')
  const metadata = useQuery({ queryKey: ['dashboard', 'asset-metadata', model.id, document.id], queryFn: ({ signal }) => client.getAssetMetadata(model.id, document.id, signal) })
  const [editing, setEditing] = useState<DashboardDocument>()
  if (!metadata.data) return metadata.isError ? <Text size="small" className="text-destructive" role="alert">{t('editor.document.fileUnavailable')}</Text> : <Skeleton className="h-48 w-full" />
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
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"><div><strong className="font-normal">{metadata.data.filename}</strong><span>{metadata.data.contentType} · {formatFileSize(metadata.data.size, i18n.language)}{metadata.data.width && metadata.data.height ? ` · ${t('media.pixelDimensions', { width: metadata.data.width, height: metadata.data.height })}` : ''}</span></div>{writable && visual && schemaSupportsEditor && <Button size="sm" variant="secondary" onClick={() => void (flush.current?.() ?? Promise.resolve(document)).then(setEditing).catch(() => undefined)}><Icon icon={icons.action.edit} />{metadata.data.kind === 'video' ? t('editor.document.editVideo') : t('editor.document.editImage')}</Button>}</div>
    {visual && usage ? <AssetUsagePreview usage={usage} client={client} /> : metadata.data.kind === 'audio' ? <MediaPlayer labels={{ playPause: t('media.player.playPause'), play: t('media.player.play'), pause: t('media.player.pause'), seek: t('media.player.seek'),
      muteUnmute: t('media.player.muteUnmute'), mute: t('media.player.mute'), unmute: t('media.player.unmute'), volume: t('media.player.volume'),
      playbackSpeed: t('media.player.playbackSpeed'), fullscreen: t('media.player.fullscreen'),
      enterFullscreen: t('media.player.enterFullscreen'), exitFullscreen: t('media.player.exitFullscreen') }} media={<audio src={url} preload="metadata" />} /> : <a href={url}>{t('editor.document.downloadFile', { filename: metadata.data.filename })}</a>}
    {writable && editing && <Suspense fallback={null}><MediaEditor model={model} document={editing} metadata={metadata.data} client={client} onClose={() => setEditing(undefined)} onSaved={saved => { setEditing(undefined); onSaved(saved) }} /></Suspense>}
  </Container>
}

function ReadOnlyRelationships({ field, value, locale }: { field: DashboardField; value: unknown; locale?: string | undefined }) {
  const { t, i18n } = useTranslation('dashboard')
  const editorial = useContext(RelatedDocuments)
  const ids = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string')
  if (!editorial || !field.relationTo || !ids.length) return formatField(field, value, t, i18n.language)
  const model = field.relationTo
  return <div className="flex flex-wrap gap-2">{ids.map(id => <Button key={id} type="button" size="sm" variant="secondary"
    onClick={event => editorial.open({ kind: 'peek', id, model, locale, opener: event.currentTarget })}><Icon icon={icons.action.preview} />{t('common.actions.peek')}<code>{id}</code></Button>)}</div>
}

function FieldValue({ field, value, locale, metadata }: { field: DashboardField; value: unknown; locale?: string | undefined; metadata?: DashboardBootstrap['localeMetadata'] }): UI {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const label = <div className="flex min-w-0 items-center gap-2">
    <span className="min-w-0 wrap-anywhere text-sm">{field.label ?? humanize(field.name)}</span>
    {!field.localized && <SharedFieldIndicator />}
  </div>
  const description = field.description && <Text size="xsmall" className="text-muted-foreground">{field.description}</Text>

  if (field.type === 'group') return <div className="grid gap-1 border-b border-border py-3 last:border-b-0">
    {label}
    {description}
    <div className="min-w-0 border-s border-border ps-3">
      {field.fields?.map(child => <FieldValue key={child.path} field={child} value={isRecord(value) ? value[child.name] : undefined} locale={locale} metadata={metadata} />)}
    </div>
  </div>
  if (field.type === 'array' || field.type === 'blocks') {
    const items = Array.isArray(value) ? value : []
    return <div className="grid min-w-0 gap-1 border-b border-border py-3 last:border-b-0">
      {label}
      {description}
      {items.length > 0 ? <ol className="grid min-w-0 gap-2 border-s border-border ps-3">
        {items.map((item, index) => {
          const record = isRecord(item) ? item : undefined
          const block = field.type === 'blocks' && record ? field.blocks?.find(candidate => candidate.id === record.type) : undefined
          const title = field.type === 'blocks'
            ? block?.label ?? (typeof record?.type === 'string' ? humanize(record.type) : t('editor.document.unlabeledBlock'))
            : t('editor.fields.array.itemNumber', { number: index + 1 })
          return <li key={typeof record?.id === 'string' ? record.id : index} className="min-w-0 border-b border-border py-2 last:border-b-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Text size="xsmall" className="wrap-anywhere">{title}</Text>
              {typeof record?.id === 'string' && <code className="min-w-0 wrap-anywhere text-xs text-muted-foreground">{record.id}</code>}
            </div>
            {(field.type === 'blocks' ? block?.fields : field.fields)?.map(child =>
              <FieldValue key={child.path} field={child} value={record?.[child.name]} locale={locale} metadata={metadata} />)}
          </li>
        })}
      </ol> : <Text size="small" className="text-muted-foreground">{t('editor.document.noItems')}</Text>}
    </div>
  }

  const usage = field.type === 'assetUsage' ? asUsage(value) : undefined
  return <div className="grid min-w-0 gap-1 border-b border-border py-3 last:border-b-0">
    {label}
    {description}
    <div lang={field.localized ? locale : undefined} dir={field.localized && locale ? metadata?.[locale]?.direction : undefined} className="mt-1 min-w-0 wrap-anywhere text-foreground">
      {usage ? <AssetUsagePreview usage={usage} client={client} />
        : field.type === 'richText' && value !== undefined && value !== null
          ? <Suspense fallback={<span className="text-muted-foreground">{t('editor.fields.loadingRichTextView')}</span>}>
            <RichTextReadOnly client={client} content={value} {...(field.richTextFeatures ? { featureNames: field.richTextFeatures } : {})} />
          </Suspense>
          : field.type === 'relationship' ? <ReadOnlyRelationships field={field} value={value} locale={locale} />
            : formatField(field, value, t, i18n.language)}
    </div>
  </div>
}

function formatField(field: DashboardField, value: unknown, t: TFunction<'dashboard'>, language: string): UI {
  if (value === undefined || value === null) return <span className="text-muted-foreground">—</span>
  if (field.type === 'checkbox') return <span className="inline-flex items-center gap-1">{value === true ? <><Icon icon={icons.control.selected} />{t('editor.fields.booleanYes')}</> : <><Icon icon={icons.control.close} />{t('editor.fields.booleanNo')}</>}</span>
  if (field.type === 'relationship') return Array.isArray(value) ? <span className="flex flex-wrap gap-1 [&>code]:rounded-sm [&>code]:bg-muted [&>code]:px-1">{value.map(item => <code key={String(item)}>{String(item)}</code>)}</span> : <code className="font-mono text-xs">{String(value)}</code>
  if (field.type === 'json' || field.type === 'mediaFraming') return <pre className="max-h-64 overflow-auto rounded-md border border-border bg-muted p-2.5 font-mono text-xs">{JSON.stringify(value, null, 2)}</pre>
  if (field.type === 'textarea') return <p className="whitespace-pre-wrap">{String(value)}</p>
  if (field.type === 'select') return field.options?.find(option => option.value === value)?.label ?? String(value)
  if (field.type === 'date' || field.type === 'datetime') return formatDate(String(value), language)
  return displayValue(value, t)
}


function DocumentHistory({ model, document, locale, workspace, metadata, client, fieldHistoryRequest, restore, restoreField, canMutate, canRestoreRevision, canManageCheckpoints, disabled }: {
  model: DashboardModel; document: DashboardDocument; locale?: string | undefined; workspace?: LocalizationWorkspace | undefined
  metadata: DashboardBootstrap['localeMetadata']; client: DashboardClient; fieldHistoryRequest?: FieldHistoryRequest | undefined
  restore(revision: DashboardRevision, locale?: string): Promise<void>
  restoreField(path: readonly string[], locale: string | undefined, value: unknown): Promise<void>
  canMutate: boolean; canRestoreRevision: boolean; canManageCheckpoints: boolean; disabled: boolean
}): UI {
  const { t, i18n } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const trigger = useRef<HTMLButtonElement>(null)
  const transitioning = useRef(false)
  const [view, setView] = useState<'history' | 'comparison'>()
  const [tab, setTab] = useState<'revisions' | 'activity'>(model.publishing ? 'revisions' : 'activity')
  const [selected, setSelected] = useState<DashboardRevision>()
  const [known, setKnown] = useState<readonly DashboardRevision[]>([])
  const [left, setLeft] = useState('published')
  const [right, setRight] = useState('draft')
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [page, setPage] = useState(1)
  const [historyLocale, setHistoryLocale] = useState(locale)
  const [activityFilter, setActivityFilter] = useState({ field: '', action: '', scope: 'all', from: '', to: '' })
  const filterActivity = (key: keyof typeof activityFilter, value: string) => {
    setActivityFilter(previous => ({ ...previous, [key]: value }))
    setPage(1)
  }
  const [field, setField] = useState<FieldHistoryRequest>()
  const [fieldRevision, setFieldRevision] = useState<string>()
  const [checkpointName, setCheckpointName] = useState<string>()
  const [pendingAction, setPendingAction] = useState<'save-checkpoint' | 'remove-checkpoint' | 'restore-field' | `restore-revision-${string}`>()
  const busy = pendingAction !== undefined
  const changingHistory = useRef(false)
  const [error, setError] = useState<unknown>()
  const scopedLocale = field?.localized ? field.locale ?? historyLocale : historyLocale
  const revisionsKey = ['dashboard', 'revisions', model.id, document.id] as const
  const revisions = useQuery({ queryKey: [...revisionsKey, scopedLocale, page],
    queryFn: ({ signal }) => client.getRevisions(model.id, document.id, scopedLocale, page, signal),
    enabled: Boolean(view && model.publishing && !field) })
  useEffect(() => {
    if (!revisions.data) return
    const entries = revisions.data.docs
    setKnown(previous => [...previous.filter(item => !entries.some(entry => entry.id === item.id)), ...entries])
  }, [revisions.data])
  const activity = useQuery({
    queryKey: ['dashboard', 'activity', model.id, document.id, scopedLocale, field?.identity, field?.localized, field ? null : activityFilter, page, document.version],
    queryFn: ({ signal }) => client.getActivity(model.id, document.id, {
      ...(scopedLocale && (field ? field.localized : activityFilter.scope !== 'shared') ? { locale: scopedLocale } : {}),
      ...(field?.identity ? { fieldIdentity: field.identity, ...(model.localization !== 'none' ? { shared: !field.localized } : {}) } : {
        ...(activityFilter.field ? { field: activityFilter.field } : {}),
        ...(activityFilter.action ? { action: activityFilter.action } : {}),
        ...(activityFilter.scope === 'all' ? {} : { shared: activityFilter.scope === 'shared' }),
        ...(activityFilter.from ? { from: new Date(activityFilter.from).toISOString() } : {}),
        ...(activityFilter.to ? { to: new Date(activityFilter.to).toISOString() } : {}),
      }), page, limit: 20,
    }, signal),
    enabled: view === 'history' && (field ? Boolean(field.identity?.length) : tab === 'activity'),
  })
  const comparison = useQuery({
    queryKey: ['dashboard', 'comparison', model.id, document.id, scopedLocale, left, right, document.version],
    queryFn: ({ signal }) => client.getRevisionComparison(model.id, document.id, left, right, scopedLocale, signal),
    enabled: view === 'comparison' && left !== right,
  })
  const detail = useQuery({
    queryKey: ['dashboard', 'revision', model.id, document.id, fieldRevision],
    queryFn: ({ signal }) => client.getRevision(model.id, document.id, fieldRevision!, signal),
    enabled: view === 'history' && Boolean(field?.identity?.length && fieldRevision),
  })
  const checkpointKey = ['dashboard', 'revision-checkpoint', model.id, document.id, selected?.id] as const
  const checkpoint = useQuery({ queryKey: checkpointKey, queryFn: ({ signal }) => client.getRevisionCheckpoint(model.id, document.id, selected!.id, signal),
    enabled: view === 'history' && Boolean(selected && selected.operation !== 'unpublish') && tab === 'revisions' })
  useEffect(() => {
    if (!fieldHistoryRequest) return
    setField(fieldHistoryRequest); setFieldRevision(undefined); setPage(1); setError(undefined); setView('history')
  }, [fieldHistoryRequest])
  const run = async (action: NonNullable<typeof pendingAction>, operation: () => Promise<void>) => {
    if (changingHistory.current) return
    changingHistory.current = true
    setPendingAction(action)
    setError(undefined)
    try { await operation() }
    catch (cause) { setError(cause) }
    finally {
      changingHistory.current = false
      setPendingAction(undefined)
    }
  }
  const saveCheckpoint = (name: string | null) => run(name === null ? 'remove-checkpoint' : 'save-checkpoint', async () => {
    if (!selected) return
    const saved = await client.saveRevisionCheckpoint(model.id, document.id, selected.id, name)
    queryClient.setQueryData(checkpointKey, saved)
    await queryClient.invalidateQueries({ queryKey: revisionsKey })
    setCheckpointName(undefined)
  })
  const close = () => { if (!busy) { setView(undefined); requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })) } }
  const openHistory = () => {
    setField(undefined); setFieldRevision(undefined); setPage(1); setError(undefined); setView('history')
  }
  const compare = (revision?: DashboardRevision) => {
    if (revision) setKnown(previous => previous.some(item => item.id === revision.id) ? previous : [...previous, revision])
    setLeft(revision ? `revision:${revision.id}` : 'published')
    setRight('draft')
    setOnlyChanges(true)
    transitioning.current = true
    setView('comparison')
  }
  const chooseLocale = (locale: string) => {
    setHistoryLocale(locale); setSelected(undefined); setCheckpointName(undefined); setPage(1)
  }
  const selectedActivity = field?.identity ? activity.data?.docs.flatMap(record => {
    const changes = record.changes.filter(change => matchesHistoryPath(change, field.identity!))
    return changes.length ? [{ ...record, changes }] : []
  }) : activity.data?.docs
  const matchingSnapshot = detail.data?.snapshot && field?.identity && (field.localized ? detail.data.scope === 'locale' && detail.data.locale === scopedLocale : detail.data.scope !== 'locale') ? detail.data.snapshot : undefined
  const workingScope = workspace ? field?.localized ? workspace.locales.find(item => item.locale === scopedLocale)?.values : workspace.shared : document
  const historyField = field?.identity && (findHistoryField(model.fields, field.identity, workingScope) ?? findHistoryField(model.fields, field.identity, matchingSnapshot))
  const historicalValue = matchingSnapshot && field?.identity ? revisionValue(matchingSnapshot, field.identity) : undefined
  const currentValue = field?.identity ? revisionValue(workingScope, field.identity) : undefined
  const availableRevisions = known.filter(revision => revision.scope !== 'locale' || revision.locale === scopedLocale)
  const resultPage = tab === 'revisions' && !field ? revisions.data : activity.data
  const comparisonResult = comparison.data
  const activityLabels: Readonly<Record<string, string>> = {
    'content.create': t('editor.document.revisionOperations.create'),
    'content.createLocale': t('editor.document.activityOperations.createLocale'),
    'content.update': t('editor.document.revisionOperations.update'),
    'content.autosave': t('editor.document.activityOperations.autosave'),
    'content.publish': t('editor.document.revisionOperations.publish'),
    'content.unpublish': t('editor.document.revisionOperations.unpublish'),
    'content.discardDraft': t('editor.document.revisionOperations.discardDraft'),
    'content.restoreRevision': t('editor.document.revisionOperations.restoreRevision'),
    'content.delete': t('common.actions.delete'),
    'content.deleteLocale': t('editor.document.activityOperations.deleteLocale'),
    'content.trash': t('trash.move'),
    'content.purge': t('trash.deletePermanently'),
    'content.restoreTrash': t('common.actions.restore'),
  }
  const revisionLabel = (revision: DashboardRevision) => t('editor.document.revisionOption', {
    operation: t(`editor.document.revisionOperations.${revision.operation}`, { defaultValue: humanize(revision.operation) }),
    version: revision.version, date: formatDate(revision.createdAt, i18n.language),
  })
  const comparisonLabel = (point: string) => {
    if (point === 'draft') return t('editor.document.currentDraft')
    if (point === 'published') return t('editor.document.currentPublished')
    const revision = availableRevisions.find(item => `revision:${item.id}` === point)
    return revision ? revisionLabel(revision) : t('editor.document.historicalRevision')
  }
  const revisionOptions = (other: string) => {
    const selectedRevision = availableRevisions.find(item => `revision:${item.id}` === other)
    return selectedRevision ? availableRevisions.filter(item => item.scope === selectedRevision.scope && item.locale === selectedRevision.locale) : availableRevisions
  }
  const comparisonScope = comparisonResult?.scope === 'shared' ? { key: '', shared: true }
    : comparisonResult?.scope === 'localized' && scopedLocale ? { key: '', locale: scopedLocale } : { key: '' }
  const compared = comparisonResult?.left.snapshot && comparisonResult.right.snapshot
    ? revisionChanges(model, comparisonResult.left.snapshot, comparisonResult.right.snapshot,
      comparisonResult.scope === 'all' && scopedLocale ? [{ key: '', shared: true }, { key: '', locale: scopedLocale }] : [comparisonScope], false, !onlyChanges) : []
  const comparisonSource = (point: string, side: 'left' | 'right') => {
    const revision = availableRevisions.find(item => `revision:${item.id}` === point)
    if (revision) {
      const scope = revision.scope === 'shared' ? t('history.values.shared') : revision.locale ? localeName(revision.locale, metadata) : revision.scope
      return <span>{revision.actorId ?? t('editor.document.unknownAuthor')} · {formatDate(revision.createdAt, i18n.language)} · {t(`editor.document.revisionOperations.${revision.operation}`, { defaultValue: humanize(revision.operation) })} · {scope}</span>
    }
    const stage = point === 'draft' ? 'draft' : 'published'
    return <span>{t(stage === 'draft' ? 'editor.document.draftContentState' : 'editor.document.publishedContentState')}{comparisonResult?.[side]?.stage ? ` · ${t(`common.status.${comparisonResult[side]!.stage}`)}` : ''}</span>
  }
  return <>
    <Tooltip content={t('editor.document.historyTitle')}><IconButton ref={trigger} type="button" size="icon-sm" variant="ghost" aria-label={t('editor.document.historyTitle')} disabled={disabled}
      onClick={openHistory}><Icon icon={icons.action.history} /></IconButton></Tooltip>
    {view === 'history' && <Drawer open onOpenChange={open => { if (!open) close() }}>
      <Drawer.Content onCloseAutoFocus={event => {
        event.preventDefault()
        if (transitioning.current) { transitioning.current = false; return }
        if (field?.identity) {
          const key = JSON.stringify([field.localized ? scopedLocale ?? null : null, ...field.identity])
          const target = Array.from(window.document.querySelectorAll<HTMLElement>('[data-editorial-field]')).find(candidate => candidate.dataset.editorialField === key)
          if (target) { target.focus({ preventScroll: true }); return }
        }
        trigger.current?.focus({ preventScroll: true })
      }}>
        <Drawer.Header><Drawer.Title>{field ? t('editor.document.historyField') : t('editor.document.historyTitle')}</Drawer.Title></Drawer.Header>
        <Drawer.Body className="min-h-0">
          <Drawer.Description className="mb-4">{field ? historyField?.label ?? field.path : getDocumentTitle(model, document) ?? model.label}
            {scopedLocale && (field?.localized || !field) ? ` · ${localeName(scopedLocale, metadata)}` : field ? ` · ${t('common.status.shared')}` : ''}</Drawer.Description>
          <div className="grid gap-3">
            {!field && <div className="flex flex-wrap gap-2">
              {model.publishing && <><Button size="sm" variant={tab === 'revisions' ? 'default' : 'secondary'} onClick={() => { setTab('revisions'); setPage(1) }}><Icon icon={icons.action.history} />{t('editor.document.versionsList')}</Button>
                <Button size="sm" variant="secondary" onClick={() => compare()}><Icon icon={icons.content.collection} />{t('editor.document.compareVersions')}</Button></>}
              <Button size="sm" variant={tab === 'activity' ? 'default' : 'secondary'} onClick={() => { setTab('activity'); setPage(1) }}><Icon icon={icons.action.history} />{t('editor.document.changelog')}</Button>
              {workspace && <Select value={historyLocale ?? ''} onValueChange={chooseLocale}><Select.Trigger aria-label={t('editor.document.historyLocale')}><Select.Value placeholder={t('localization.language')} /></Select.Trigger>
                <Select.Content>{workspace.locales.map(item => <Select.Item key={item.locale} value={item.locale}><LocaleLabel locale={item.locale} metadata={metadata} /></Select.Item>)}</Select.Content></Select>}
            </div>}
            {!field && tab === 'activity' && <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label={t('editor.document.changedFieldFilter')} placeholder={t('editor.document.fieldPath')} value={activityFilter.field} onChange={event => filterActivity('field', event.target.value)} />
              <Select value={activityFilter.action || 'all'} onValueChange={value => filterActivity('action', value === 'all' ? '' : value)}>
                <Select.Trigger aria-label={t('editor.document.activityAction')}><Select.Value /></Select.Trigger><Select.Content>
                  <Select.Item value="all">{t('editor.document.allActions')}</Select.Item>
                  {['create', 'createLocale', 'update', 'autosave', 'publish', 'unpublish', 'discardDraft', 'restoreRevision', 'delete', 'deleteLocale'].map(action => <Select.Item key={action} value={`common.content.${action}`}>{activityLabels[`common.content.${action}`]}</Select.Item>)}
                </Select.Content></Select>
              {workspace && <Select value={activityFilter.scope} onValueChange={value => filterActivity('scope', value)}>
                <Select.Trigger aria-label={t('editor.document.activityScope')}><Select.Value /></Select.Trigger><Select.Content><Select.Item value="all">{t('editor.document.allScopes')}</Select.Item>
                  <Select.Item value="shared">{t('common.status.shared')}</Select.Item><Select.Item value="localized">{t('localization.locale')}</Select.Item></Select.Content></Select>}
              <Input aria-label={t('editor.document.activityFrom')} type="datetime-local" value={activityFilter.from} onChange={event => filterActivity('from', event.target.value)} />
              <Input aria-label={t('editor.document.activityTo')} type="datetime-local" value={activityFilter.to} onChange={event => filterActivity('to', event.target.value)} />
            </div>}
            {error !== undefined && <Text role="alert" size="small" className="text-destructive">{messageText(t, error)}</Text>}
            {field && !field.identity?.length ? <Text size="small" className="text-muted-foreground">{t('editor.document.noFieldIdentity')}</Text>
              : tab === 'revisions' && !field ? <>
                {revisions.isError ? <InlineError error={revisions.error} retrying={revisions.isFetching} retry={() => void revisions.refetch()} /> : revisions.isPending ? <Text size="small" role="status">{t('editor.document.loadingRevisions')}</Text>
                  : !revisions.data.docs.length ? <Text size="small" className="text-muted-foreground">{t('editor.document.noRevisions')}</Text>
                  : revisions.data.docs.map(revision => <div key={revision.id} className="grid gap-2 border-b border-border pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2"><Text size="small">{t(`editor.document.revisionOperations.${revision.operation}`, { defaultValue: humanize(revision.operation) })}</Text><Text size="xsmall" className="text-muted-foreground">{formatDate(revision.createdAt, i18n.language)}</Text></div>
                    <Text size="xsmall" className="text-muted-foreground">{t('editor.document.revisionVersion', { version: revision.version, scope: revision.locale ? localeName(revision.locale, metadata) : revision.scope === 'shared' ? t('editor.document.sharedFields') : revision.scope })}{revision.actorId ? ` · ${revision.actorId}` : ''}</Text>
                    {revision.checkpoint && <Text size="small">{revision.checkpoint.name}</Text>}
                    {revision.changedFields?.length ? <Text size="xsmall" className="wrap-anywhere text-muted-foreground">{revision.changedFields.join(', ')}</Text> : null}
                    <div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => { setSelected(revision); setCheckpointName(undefined) }}><Icon icon={icons.action.preview} />{t('editor.document.viewRevision')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => compare(revision)}><Icon icon={icons.content.collection} />{t('editor.document.compare')}</Button>
                      {canMutate && canRestoreRevision && revision.operation !== 'unpublish' && <Button size="sm" variant="ghost" loading={pendingAction === `restore-revision-${revision.id}`} disabled={busy} onClick={() => void run(`restore-revision-${revision.id}`, async () => {
                        if (!await prompt(t => ({ title: t('editor.document.restoreRevisionTitle'), description: revision.scope === 'shared'
                          ? t('editor.document.restoreSharedRevision') : t('editor.document.restoreRecordedValues'),
                        confirmText: t('editor.document.restoreRevisionAction'), confirmIcon: icons.action.restore, cancelText: t('common.actions.cancel') }))) return
                        await restore(revision, revision.locale ?? scopedLocale)
                        await queryClient.invalidateQueries({ queryKey: revisionsKey })
                        setView(undefined)
                      })}><Icon icon={icons.action.restore} />{t('editor.document.restoreDraft')}</Button>}
                    </div>
                    {selected?.id === revision.id && <div className="grid gap-2 rounded-md bg-muted p-3">
                      <RevisionSnapshot client={client} model={model} document={document} revision={revision} />
                      {checkpoint.isError ? <InlineError error={checkpoint.error} retrying={checkpoint.isFetching} retry={() => void checkpoint.refetch()} /> : checkpoint.data?.checkpoint && <Text size="xsmall" className="text-muted-foreground">{formatDate(checkpoint.data.checkpoint.createdAt, i18n.language)}{checkpoint.data.checkpoint.creator ? ` · ${checkpoint.data.checkpoint.creator}` : ''}</Text>}
                      {checkpoint.data && canManageCheckpoints && <div className="flex flex-wrap items-center gap-2">
                        {checkpointName === undefined ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => setCheckpointName(checkpoint.data.checkpoint?.name ?? '')}>
                          <Icon icon={icons.action.edit} />{checkpoint.data.checkpoint ? t('editor.document.renameCheckpoint') : t('editor.document.nameCheckpoint')}</Button> : <>
                          <Input aria-label={t('editor.document.checkpointName')} maxLength={80} value={checkpointName} onChange={event => setCheckpointName(event.target.value)} />
                          <Button size="sm" loading={pendingAction === 'save-checkpoint'} disabled={!checkpointName.trim() || busy} onClick={() => void saveCheckpoint(checkpointName)}><Icon icon={icons.action.save} />{t('editor.document.saveCheckpoint')}</Button>
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setCheckpointName(undefined)}>{t('common.actions.cancel')}</Button>
                        </>}
                        {checkpoint.data.checkpoint && <Button size="sm" variant="destructive" loading={pendingAction === 'remove-checkpoint'} disabled={busy} onClick={() => void saveCheckpoint(null)}><Icon icon={icons.action.delete} />{t('editor.document.removeCheckpoint')}</Button>}
                      </div>}
                    </div>}
                  </div>)}
              </> : <>
                {activity.isError ? <InlineError error={activity.error} retrying={activity.isFetching} retry={() => void activity.refetch()} /> : activity.isPending ? <Text size="small" role="status">{t('editor.document.loadingChangelog')}</Text>
                  : !selectedActivity?.length ? <Text size="small" className="text-muted-foreground">{field ? t('editor.document.historyNoFieldChanges') : t('editor.document.historyNoOperations')}</Text>
                  : selectedActivity.map(record => <article key={record.id} className="grid gap-2 border-b border-border pb-3">
                    <Text size="small">{Object.hasOwn(activityLabels, record.action) ? activityLabels[record.action] : record.action} · {formatDate(record.createdAt, i18n.language)}</Text>
                    <Text size="xsmall" className="text-muted-foreground">{[record.actor.id, record.locale ? localeName(record.locale, metadata) : record.scope, record.versionAfter === undefined ? undefined : `v${record.versionAfter}`].filter(Boolean).join(' · ')}</Text>
                    {record.changes.length ? record.changes.map((item, index) => <ActivityChangeView key={index} value={item} />)
                      : <Text size="xsmall" className="text-muted-foreground">{t('editor.document.noFieldChanges')}</Text>}
                    {field && record.revisionReferences.length > 0 && <div className="flex flex-wrap gap-2">{record.revisionReferences.map(id => <Button key={id} size="sm" variant="secondary"
                      onClick={() => setFieldRevision(id)}><Icon icon={icons.action.preview} />{t('editor.document.inspectRevision')}{record.revisionReferences.length > 1 ? id.slice(-6) : ''}</Button>)}</div>}
                  </article>)}
                {fieldRevision && (detail.isError ? <InlineError error={detail.error} retrying={detail.isFetching} retry={() => void detail.refetch()} /> : detail.isPending ? <Text size="small">{t('editor.document.loadingRevision')}</Text>
                  : !matchingSnapshot || !historyField || !field?.identity ? <Text size="small">{t('editor.document.fieldAbsent')}</Text>
                  : <div className="grid gap-2 rounded-md bg-muted p-3">
                    <RevisionChangeList changes={[{ field: historyField, path: field.identity, key: fieldRevision, scope: { key: '' }, name: field.path, before: historicalValue, after: currentValue, details: [] }]}
                      before={detail.data?.version === undefined ? t('editor.document.viewRevision') : t('editor.document.revisionNumber', { version: detail.data.version })} after={t('editor.document.latestSavedValue')} />
                    {canMutate && recoveryField(historyField) && historicalValue !== undefined && !equalContent(historicalValue, currentValue) && <Button size="sm" loading={pendingAction === 'restore-field'} disabled={busy}
                      onClick={() => void run('restore-field', async () => {
                        if (!await prompt(t => ({ title: t('editor.document.restoreFieldTitle'), description: t('editor.document.restoreFieldDescription'), confirmText: t('editor.document.restoreFieldAction'), confirmIcon: icons.action.restore, cancelText: t('common.actions.cancel') }))) return
                        await restoreField(field.identity!, field.localized ? scopedLocale : undefined, historicalValue)
                        await queryClient.invalidateQueries({ queryKey: revisionsKey })
                        setView(undefined)
                      })}><Icon icon={icons.action.restore} />{t('editor.document.restoreField')}</Button>}
                  </div>)}
              </>}
          </div>
        </Drawer.Body>
        {resultPage && resultPage.totalPages > 1 && <Drawer.Footer><Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(current => current - 1)}><Icon icon={icons.control.left} />{t('common.actions.previous')}</Button>
          <Text size="small">{page} / {resultPage.totalPages}</Text><Button size="sm" variant="secondary" disabled={page >= resultPage.totalPages} onClick={() => setPage(current => current + 1)}><Icon icon={icons.control.right} />{t('common.actions.next')}</Button></Drawer.Footer>}
      </Drawer.Content>
    </Drawer>}
    {view === 'comparison' && <FocusModal open onOpenChange={open => { if (!open) setView('history') }}>
      <FocusModal.Content className="mx-auto h-full w-full max-w-6xl sm:my-auto sm:h-[min(900px,calc(100dvh-1rem))]">
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('editor.document.compareTitle')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0"><div className="mx-auto grid max-w-[920px] gap-3 px-6 py-5">
          <div className="grid gap-1"><FocusModal.Description className="font-medium text-foreground">{getDocumentTitle(model, document) ?? model.label}</FocusModal.Description>
            <Text size="xsmall" className="text-muted-foreground">{model.label}{scopedLocale ? ` · ${localeName(scopedLocale, metadata)}` : ''}</Text></div>
          <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">{([
            { value: left, onChange: setLeft, key: 'compareBefore' },
            { value: right, onChange: setRight, key: 'compareAfter' },
          ] as const).map(({ value, onChange, key }, index) => <div key={key} className="grid min-w-0 gap-1.5">
            <Text size="xsmall" className="font-medium">{t(`editor.document.${key}`)}</Text><Select value={value} onValueChange={onChange}>
              <Select.Trigger aria-label={t(`editor.document.${key}`)}><Select.Value /></Select.Trigger><Select.Content>
                <Select.Item value="draft">{t('editor.document.currentDraft')}</Select.Item><Select.Item value="published">{t('editor.document.currentPublished')}</Select.Item>
                {revisionOptions(index === 0 ? right : left).map(revision => <Select.Item key={revision.id} value={`revision:${revision.id}`}>{revisionLabel(revision)}</Select.Item>)}
              </Select.Content></Select><Text size="xsmall" className="min-h-4 text-muted-foreground">{comparisonSource(value, index === 0 ? 'left' : 'right')}</Text></div>)}
            <Button type="button" size="icon-sm" variant="ghost" aria-label={t('editor.document.swapVersions')} title={t('editor.document.swapVersions')}
              disabled={left === right} onClick={() => { setLeft(right); setRight(left) }}><icons.control.sort aria-hidden="true" /></Button>
          </div>
          {left === right ? <Text size="small">{t('editor.document.selectVersion')}</Text> : comparison.isError ? <InlineError error={comparison.error} retrying={comparison.isFetching} retry={() => void comparison.refetch()} />
            : comparison.isPending ? <Text size="small" role="status">{t('editor.document.loadingComparison')}</Text>
            : comparisonResult && (!comparisonResult.left.snapshot || !comparisonResult.right.snapshot) ? <Text size="small">{t('editor.document.noSavedComparison', { version: comparisonLabel(!comparisonResult.left.snapshot ? left : right) })}</Text>
            : <><div className="flex flex-wrap items-center justify-between gap-3 border-y border-border py-3">
              <Text size="small" className="font-medium">{t('editor.document.comparisonChanges', { count: comparisonResult?.diff.changedFields.length ?? 0 })}</Text>
              <label className="flex items-center gap-2 text-sm"><span>{t('editor.document.onlyChanges')}</span><Switch checked={onlyChanges} onCheckedChange={setOnlyChanges} aria-label={t('editor.document.onlyChanges')} /></label>
            </div>
              {[comparisonResult?.left, comparisonResult?.right].map((source, index) => source?.unavailablePaths?.length ? <Text size="xsmall" className="wrap-anywhere text-muted-foreground" key={index}>
                {t('editor.document.comparisonUnknownFields', { version: comparisonLabel(index === 0 ? left : right) })} {source.unavailablePaths.join(', ')}
              </Text> : null)}{compared.length ? <RevisionChangeList changes={compared} metadata={metadata}
                before={comparisonLabel(left)} after={comparisonLabel(right)} renderValue={(field, value, locale) => <FieldValue field={field} value={value} locale={locale} metadata={metadata} />} />
                : <div className="grid justify-items-center gap-2 rounded-lg border border-dashed border-border px-6 py-12 text-center"><icons.status.success className="size-6 text-success" aria-hidden="true" />
                  <Text size="small" className="font-medium">{t(onlyChanges ? 'editor.document.noComparisonChanges' : 'editor.document.noComparableFields')}</Text>
                  <Text size="xsmall" className="max-w-md text-muted-foreground">{t('editor.document.comparisonReadOnly')}</Text></div>}</>}
        </div></FocusModal.Body>
        <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.close')}</Button></FocusModal.Close></FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>}
  </>
}

function findHistoryField(fields: readonly DashboardField[], path: readonly string[], values: unknown): DashboardField | undefined {
  const [name, next, ...rest] = path
  const field = fields.find(candidate => candidate.name === name && candidate.trackChanges !== false)
  if (!field || next === undefined || name === undefined) return field
  const fieldValue = revisionValue(values, [name])
  if (next.startsWith('@') && field.type === 'blocks' && rest[0]) {
    const row = revisionValue(fieldValue, [next])
    if (isRecord(row)) return findHistoryField(field.blocks?.find(block => block.id === row.type)?.fields ?? [], rest, row)
    return undefined
  }
  return next.startsWith('@')
    ? findHistoryField(field.fields ?? [], rest, revisionValue(fieldValue, [next]))
    : findHistoryField(field.fields ?? [], [next, ...rest], fieldValue)
}

function matchesHistoryPath(input: unknown, identity: readonly string[]): boolean {
  if (!isRecord(input) || !Array.isArray(input.path) || input.path.length < identity.length) return false
  return identity.every((segment, index) => {
    const part = (input.path as unknown[])[index]
    return isRecord(part) && (segment.startsWith('@') ? part.id === segment.slice(1) : part.name === segment)
  })
}

function RevisionSnapshot({ client, model, document, revision }: {
  client: DashboardClient; model: DashboardModel; document: DashboardDocument; revision: DashboardRevision
}): UI {
  const { t } = useTranslation('dashboard')
  const detail = useQuery({ queryKey: ['dashboard', 'revision', model.id, document.id, revision.id],
    queryFn: ({ signal }) => client.getRevision(model.id, document.id, revision.id, signal) })
  if (detail.isError) return <InlineError error={detail.error} retrying={detail.isFetching} retry={() => void detail.refetch()} />
  if (detail.isPending) return <Text size="small" role="status">{t('editor.document.loadingRevision')}</Text>
  const snapshot = detail.data.snapshot
  if (!snapshot) return <Text size="small" className="text-muted-foreground">{t('editor.document.noHistoricalValues')}</Text>
  const showFields = (fields: readonly DashboardField[], prefix: readonly string[] = []): UI => fields.map(field => {
    const path = [...prefix, field.name]
    const value = revisionValue(snapshot, path)
    if (value === undefined || field.trackChanges === false) return null
    if (field.type === 'group') return showFields(field.fields ?? [], path)
    return <div key={field.path} className="grid gap-1">
      <Text size="xsmall">{field.label ?? path.join(' / ')}</Text>
      <RevisionValue value={value} field={field} />
    </div>
  })
  return <div className="grid gap-2">{showFields(model.fields)}
    {detail.data.unavailablePaths?.length ? <Text size="xsmall" className="wrap-anywhere text-muted-foreground">{t('editor.document.historyMissingSchema', { fields: detail.data.unavailablePaths.join(', ') })}</Text> : null}
  </div>
}

function ActivityChangeView({ value }: { value: import('@aonida/backend/browser').JsonValue }): UI {
  const { t } = useTranslation('dashboard')
  if (!isRecord(value)) return <div className="grid gap-2 rounded-md bg-muted p-2 text-xs sm:grid-cols-[minmax(100px,180px)_75px_minmax(0,1fr)]">{t('editor.document.comparisonUnavailable')}</div>
  const path = Array.isArray(value.path) ? value.path.flatMap(part => isRecord(part) && typeof part.name === 'string' ? [part.name] : isRecord(part) && typeof part.nodeType === 'string' ? [`${humanize(part.nodeType)}${typeof part.id === 'string' ? ` · ${part.id.slice(0, 8)}` : ''}`] : isRecord(part) && typeof part.id === 'string' ? [`[${part.id}]`] : []).join(' / ') : t('editor.document.historyContent')
  const beforeKind = isRecord(value.before) ? value.before.kind : undefined
  const afterKind = isRecord(value.after) ? value.after.kind : undefined
  const before = beforeKind === 'value' && isRecord(value.before) ? value.before.value : undefined
  const after = afterKind === 'value' && isRecord(value.after) ? value.after.value : undefined
  return <div className="grid gap-2 rounded-md bg-muted p-2 text-xs sm:grid-cols-[minmax(100px,180px)_75px_minmax(0,1fr)]"><strong className="font-normal">{path || t('editor.document.historyContent')}</strong><span className="text-muted-foreground data-[kind=added]:text-success data-[kind=removed]:text-destructive" data-kind={String(value.kind ?? 'modified')}>{t(`history.values.${String(value.kind ?? 'modified')}`, { defaultValue: humanize(String(value.kind ?? 'modified')) })}</span><div className="flex min-w-0 flex-wrap gap-2 wrap-anywhere text-muted-foreground"><span>{beforeKind === 'redacted' ? t('editor.document.historyRedacted') : beforeKind === 'missing' || before === undefined ? '—' : summarizeRichTextChange(before, t)}</span><span aria-hidden="true">→</span><span>{afterKind === 'redacted' ? t('editor.document.historyRedacted') : afterKind === 'missing' || after === undefined ? '—' : summarizeRichTextChange(after, t)}</span></div></div>
}

function summarizeRichTextChange(input: unknown, t: TFunction<'dashboard'>): string {
  const value = input
  if (!isRecord(value)) return displayValue(value, t)
  if (typeof value.text === 'string') {
    const marks = Array.isArray(value.marks) ? value.marks.flatMap(mark => isRecord(mark) && typeof mark.type === 'string' ? [humanize(mark.type)] : []) : []
    return `${value.text}${marks.length ? ` · ${marks.join(', ')}` : ''}`.slice(0, 240)
  }
  const nodeType = typeof value.type === 'string' ? humanize(value.type) : undefined
  if (Array.isArray(value.content)) {
    const text = value.content.flatMap(child => isRecord(child) ? [summarizeRichTextChange(child, t)] : []).filter(item => item && item !== t('common.content.structuredValue')).join(' ')
    if (text) return (nodeType ? t('editor.document.historyNodeText', { node: nodeType, text }) : text).slice(0, 240)
  }
  if (isRecord(value.attrs)) {
    const node = nodeType ?? t('editor.richText.title')
    const attributes = Object.keys(value.attrs).filter(key => key !== 'id').join(', ')
    return attributes ? t('editor.document.historyNodeAttributes', { node, attributes }) : t('editor.document.historyAttributesUpdated', { node })
  }
  return nodeType ? t('editor.document.historyNodeContent', { node: nodeType }) : displayValue(value, t)
}

function DocumentActions({ model, models, locales, document, savedDocument, locale, client, flush, disabled, workspace, localeMetadata, onReview, onUnpublish,
  onRefresh, onError, revealField, onRelated, onCopyMissing, duplicateDraft, onSchedule, contextual, reviewOnly, stage, allLocales, writable }: {
  model: DashboardModel; models: readonly DashboardModel[]; locales: readonly string[]; document: DashboardDocument; locale?: string | undefined; client: DashboardClient; flush: EditorFlushRef
  savedDocument: DashboardDocument | null | undefined
  disabled: boolean; workspace?: LocalizationWorkspace | undefined; localeMetadata?: DashboardBootstrap['localeMetadata']
  onReview?: ((opener: HTMLElement | null) => void) | undefined; onUnpublish(locale: string): void; onRefresh(): void; onError(message: unknown): void
  revealField(issue: IntegrityIssue): void
  onRelated?: ((request: RelatedDocumentRequest) => void) | undefined
  onCopyMissing?: (() => void) | undefined
  duplicateDraft?: (() => Promise<void>) | undefined
  onSchedule(action: 'publish' | 'unpublish', window: boolean): void
  contextual: boolean; reviewOnly: boolean; stage: 'draft' | 'published'; allLocales: boolean; writable: boolean
}): UI {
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
  const editable = stage === 'draft' && writable && !disabled && model.access?.update !== false
  const canCreateAnother = editable && model.access?.create !== false && !contextual && !reviewOnly && !model.singleton && !model.upload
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
  const runDuplicate = async () => {
    if (!canCreateAnother || !duplicateDraft || busy) return
    setBusy(true)
    try { await duplicateDraft() }
    catch (error) { onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const run = async (action: 'unpublish' | 'discard'): Promise<void> => {
    if (!editable || document.version === undefined || busy) return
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
    } catch (error) { onError(error) }
    finally { if (mounted.current) setBusy(false) }
  }
  const remove = async (translation: boolean): Promise<void> => {
    if (!editable || busy) return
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
    } catch (error) { onError(error) }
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
  const canManageDraft = editable && !reviewOnly && (model.access?.publication !== false || model.access?.trash !== false)
  const canUnpublishLocales = (recordCapabilities?.unpublish ?? model.access?.unpublish !== false) && allLocales && publishedLocales.length > 0
  const canSchedule = canManageDraft && model.publishing && Boolean(workspace)
  const canDiscard = model.access?.discard !== false && (recordCapabilities?.unpublish ?? true) && !allLocales && model.publishing
  const canDeleteTranslation = (recordCapabilities?.delete ?? model.access?.trash !== false) && canManageDraft && !allLocales && !contextual && Boolean(locale) && model.localization !== 'none'
  const canMoveToTrash = (recordCapabilities?.delete ?? model.access?.trash !== false) && canManageDraft && !contextual && !model.singleton && !model.upload

  return <>
    <DropdownMenu>
      <Tooltip content={t('editor.document.actions')}>
        <DropdownMenu.Trigger asChild>
          <IconButton ref={trigger} type="button" size="icon-sm" variant="ghost" disabled={disabled || busy} aria-label={t('editor.document.actions')}>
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
            {canCreateAnother && <DropdownMenu.Item disabled={busy} onSelect={() => void saveAndCreateAnother()}><Icon icon={icons.action.save} />{t('editor.document.saveCreateAnother')}</DropdownMenu.Item>}
            {duplicateDraft && canCreateAnother && savedDocument && <DropdownMenu.Item disabled={busy} onSelect={() => void runDuplicate()}><Icon icon={icons.action.duplicate} />{t('editor.document.duplicateDraft')}</DropdownMenu.Item>}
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
        {(canUnpublishLocales || canManageDraft && (canDiscard || canSchedule)) && <>
          <DropdownMenu.Separator />
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.draftAndPublication')}</DropdownMenu.Label>
            {canSchedule && <DropdownMenu.Item onSelect={() => onSchedule('publish', false)}><Icon icon={icons.action.publish} />{t('publishing.schedulePublish')}</DropdownMenu.Item>}
            {canSchedule && <DropdownMenu.Item onSelect={() => onSchedule('publish', true)}><Icon icon={icons.action.publish} />{t('publishing.scheduleWindow')}</DropdownMenu.Item>}
            {canSchedule && (publishedLocales.length > 0 || document.status === 'published' || document.status === 'modified') &&
              <DropdownMenu.Item onSelect={() => onSchedule('unpublish', false)}><Icon icon={icons.action.unpublish} />{t('publishing.scheduleUnpublish')}</DropdownMenu.Item>}
            {canUnpublishLocales && <DropdownMenu.SubMenu>
              <DropdownMenu.SubMenuTrigger><Icon icon={icons.action.unpublish} />{t('publishing.unpublish')}</DropdownMenu.SubMenuTrigger>
              <DropdownMenu.SubMenuContent className={`${editorialMenuDensity} max-h-[60vh]`}>
                {publishedLocales.map(variant => <DropdownMenu.Item key={variant.locale} onSelect={() => onUnpublish(variant.locale)}>
                  <LocaleLabel locale={variant.locale} metadata={localeMetadata} />
                </DropdownMenu.Item>)}
              </DropdownMenu.SubMenuContent>
            </DropdownMenu.SubMenu>}
            {canDiscard && (document.status === 'published' || document.status === 'modified') && <DropdownMenu.Item onSelect={() => void run('unpublish')}><Icon icon={icons.action.unpublish} />{t('publishing.unpublish')}</DropdownMenu.Item>}
            {canDiscard && <DropdownMenu.Item variant="destructive" disabled={document.status === 'draft'} onSelect={() => void run('discard')}><Icon icon={icons.action.discard} />{t('editor.document.discardDraft')}</DropdownMenu.Item>}
          </DropdownMenu.Group>
        </>}
        {(canDeleteTranslation || canMoveToTrash) && <>
          <DropdownMenu.Separator />
          <DropdownMenu.Group>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.removal')}</DropdownMenu.Label>
            {canDeleteTranslation && <DropdownMenu.Item variant="destructive" onSelect={() => void remove(true)}><Icon icon={icons.action.delete} />{t('editor.document.deleteTranslation')}</DropdownMenu.Item>}
            {canMoveToTrash && <DropdownMenu.Item variant="destructive" onSelect={() => void remove(false)}><Icon icon={icons.action.delete} />{t('trash.move')}</DropdownMenu.Item>}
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
      const revisions = await client.getRevisions(model, id, locale, page)
      for (const revision of revisions.docs) {
        if (revision.version > version) continue
        if (revision.operation === 'publish' || revision.operation === 'unpublish') return false
        seenVersions.add(revision.version)
        if (revision.operation === 'create' && revision.version === 1) foundCreation = true
      }
      if (page >= revisions.totalPages) break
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


