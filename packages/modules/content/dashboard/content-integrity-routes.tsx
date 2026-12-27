import { DataView } from 'aonida/dashboard/layouts/data-view.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { Icon, StatusBadge, Button, IconButton, DropdownMenu, Select, Heading, Text, Drawer } from 'aonida/ui'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { isUnavailableResource, modelInPerspective, workspaceAccess } from 'aonida/dashboard/workspace/workspace-access.js'
import { refreshEditorialFeed, refreshWorkspaceSearch } from 'aonida/dashboard/api/dashboard-queries.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { DashboardMessageError, message, messageText } from 'aonida/dashboard/i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useEffect, useRef, useState } from 'react'
import { icons } from 'aonida/dashboard/components/icons.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { DataTable } from 'aonida/dashboard/components/data-table.js'
import { createDataTableColumnHelper } from 'aonida/dashboard/components/data-table.js'
import { useDataTable } from 'aonida/dashboard/components/data-table.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { allLocaleOption, defaultModelLocale, resolveLocaleScope } from 'aonida/dashboard/workspace/locale-scope.js'
import { LocaleLabel, localeName } from 'aonida/dashboard/components/locale-label.js'
import { LocaleFlag } from 'aonida/dashboard/components/locale-flag.js'
import { CollectionSkeleton, CollectionToolbar } from 'aonida/dashboard/models/components/collection-surface.js'
import { supportsTrash } from 'aonida/contracts/dashboard'
import { ErrorPanel, InlineError } from 'aonida/dashboard/components/dashboard-states.js'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'
import { formatDate } from 'aonida/dashboard/components/dashboard-format.js'
import { ImpactStatus, IntegrityIssues, integrityFieldKey } from './integrity-drawer.js'
import { mediaUsageKey } from 'aonida/dashboard/api/media-state.js'
import { Page } from 'aonida/dashboard/layouts/page.js'
import type { IntegrityIssue, TrashEntry } from '@aonida/modules/browser'

type HealthRow = { id: string; title: string; issues: readonly IntegrityIssue[]; unavailable?: true }
const healthColumns = createDataTableColumnHelper<HealthRow>()
const trashColumns = createDataTableColumnHelper<TrashEntry>()

function paginationLabels(t: TFunction<'dashboard'>, results: string) {
  return {
    of: t('collections.table.pagination.of'), results, pages: t('collections.table.pagination.pages'),
    prev: t('collections.table.pagination.previous'), next: t('collections.table.pagination.next'),
  }
}

export function ContentHealthRoute() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const bootstrap = useBootstrap().data
  const search = useSearch({ from: dashboardRoutes.health })
  const navigate = useNavigate({ from: dashboardRoutes.health })
  const candidates = workspaceAccess(bootstrap?.models ?? [], search.stage).models.filter(model => !model.upload)
  const model = search.model ? candidates.find(item => item.id === search.model) : candidates[0]
  const scope = resolveLocaleScope(bootstrap, model, search.locale)
  const [detail, setDetail] = useState<{ id: string; key: string }>()
  const detailOpener = useRef<HTMLButtonElement>(null)
  const collectionPicker = useRef<HTMLButtonElement>(null)
  const stage = search.stage
  const page = search.page ?? 1
  const allLocales = scope.selection === allLocaleOption && model?.localization !== 'none'
  const input: Parameters<typeof client.contentHealth>[0] = {
    model: model?.id ?? '', stage, pagination: { mode: 'page', page, limit: 10, total: true }, locale: allLocales ? defaultModelLocale(bootstrap, model) : scope.activeLocale, workspace: allLocales ? allLocaleOption : undefined,
    q: model?.titleField ? search.q?.trim() || undefined : undefined, severity: search.severity, category: search.category,
  }
  const context = JSON.stringify(input)
  const needsLocaleContext = model?.localization !== 'none' && !scope.activeLocale
  const health = useQuery({ queryKey: ['dashboard', 'content-health', model?.id, input], enabled: Boolean(model && !needsLocaleContext),
    queryFn: ({ signal }) => client.contentHealth(input, signal) })
  const data = model && health.isSuccess ? health.data : undefined
  const healthPage = data?.pagination !== false && data?.pagination.mode === 'page' ? data.pagination : undefined
  const shown = detail && detail.key === context ? data?.results.find(row => row.id === detail.id) : undefined
  const table = useDataTable<HealthRow>({
    perspectives: { id: 'content.health' },
    data: data?.results ?? [], getRowId: row => row.id,
    rowCount: healthPage?.total?.items ?? 0,
    search: { state: model?.titleField ? search.q ?? '' : '', debounce: 300, onSearchChange: q => void navigate({ search: { ...search, q, page: 1 }, replace: true }) },
    pagination: { state: { pageIndex: (healthPage?.page ?? page) - 1, pageSize: healthPage?.limit ?? 10 }, onPaginationChange: next => void navigate({ search: { ...search, page: next.pageIndex + 1 } }) },
    autoResetPageIndex: false,
    filters: model ? [{ id: 'severity', label: t('integrity.severity'), type: 'select', options: [
      { value: 'blocking', label: t('integrity.blocking') },
      { value: 'warning', label: t('integrity.warnings') },
      { value: 'info', label: t('integrity.info') },
    ] }] : [],
    filtering: { state: search.severity ? { severity: search.severity } : {}, onFilteringChange: ({ severity }) =>
      void navigate({ search: (previous: typeof search) => ({ ...previous, severity: severity === 'blocking' || severity === 'warning' || severity === 'info' ? severity : undefined, page: 1 }) }) },
    columns: [
      healthColumns.accessor('title', { header: t('collections.table.document'), enableHiding: false, cell: ({ row }) => <Button type="button" size="sm" variant="ghost" aria-haspopup="dialog"
        className="h-auto max-w-full justify-start whitespace-normal text-start wrap-anywhere" onClick={event => {
          detailOpener.current = event.currentTarget
          setDetail({ id: row.original.id, key: context })
        }}>{row.original.title || row.original.id}</Button> }),
      healthColumns.display({ id: 'findings', header: t('integrity.health.findings'), cell: ({ row }) => {
        if (row.original.unavailable) return <StatusBadge color="grey">{t('integrity.health.notChecked')}</StatusBadge>
        const blocking = row.original.issues.filter(issue => issue.severity === 'blocking').length
        const warnings = row.original.issues.filter(issue => issue.severity === 'warning').length
        const info = row.original.issues.length - blocking - warnings
        return <div className="flex flex-wrap gap-1.5">
          {blocking > 0 && <StatusBadge color="red">{t('integrity.health.blockingCount', { count: blocking })}</StatusBadge>}
          {warnings > 0 && <StatusBadge color="orange">{t('integrity.health.warningCount', { count: warnings })}</StatusBadge>}
          {info > 0 && <StatusBadge color="grey">{t('integrity.info')} {info}</StatusBadge>}
        </div>
      } }),
    ],
  })
  const emptyHeading = data?.evaluated
    ? t(search.severity || search.category ? 'integrity.health.emptyStates.noMatchingFindings' : 'integrity.health.emptyStates.noFindings')
    : t(input.q ? 'integrity.health.emptyStates.noMatches' : page > 1 ? 'integrity.health.emptyStates.noDocumentsOnPage' : 'integrity.health.emptyStates.noDocuments')
  const emptyState = { heading: emptyHeading }
  return <Page>
    <DataTable instance={table}>
      <><Page.Header><div className="min-w-0"><Page.Title>{t('navigation.contentHealth')}</Page.Title><Page.Description>{t('integrity.health.description')}</Page.Description></div></Page.Header>
      <Page.Main className="grow"><DataView>
        <DataView.Toolbar>{candidates.length > 0 && <CollectionToolbar
          searchLabel={model?.titleField ? t('integrity.health.search') : undefined}
          refreshing={health.isFetching && !health.isPending}
          views={<div className="flex min-w-0 flex-wrap justify-end gap-1.5"><DataTable.Perspectives />
            <Button type="button" size="sm" variant="secondary" disabled={!data} loading={health.isFetching} onClick={() => void health.refetch()}>{t('integrity.health.recheck')}</Button>
            <Select size="small" value={search.category ?? 'all'} onValueChange={value => void navigate({ search: { ...search, category: value === 'all' ? undefined : value, page: 1 } })}>
              <Select.Trigger className="w-auto max-w-48" aria-label={t('integrity.health.category')}><Select.Value /></Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('integrity.allIssues')}</Select.Item>
                <Select.Item value="validation">{t('integrity.health.validation')}</Select.Item>
                <Select.Item value="relationships">{t('integrity.health.relationships')}</Select.Item>
                <Select.Item value="localization">{t('integrity.health.localization')}</Select.Item>
                <Select.Item value="publication">{t('integrity.health.publication')}</Select.Item>
              </Select.Content>
            </Select>
            <Select size="small" value={model?.id ?? ''} onValueChange={value => void navigate({ search: { ...search, model: value, q: '', page: 1 } })}>
              <Select.Trigger ref={collectionPicker} className="w-auto max-w-48" aria-label={t('integrity.health.model')}><Select.Value placeholder={t('integrity.health.chooseModel')} /></Select.Trigger>
              <Select.Content>{candidates.map(item => <Select.Item key={item.id} value={item.id}>{item.label}</Select.Item>)}</Select.Content>
            </Select>
            {model && model.localization !== 'none' && <Select size="small" value={scope.selection ?? 'all'} onValueChange={locale => void navigate({ search: { ...search, locale, page: 1 } })}>
              <Select.Trigger className="w-auto max-w-48" aria-label={t('localization.locale')}><Select.Value /></Select.Trigger>
              <Select.Content>
                <Select.Item value="all" textValue={t('localization.allLocales')}><span className="inline-flex items-center gap-2"><LocaleFlag />{t('localization.allLocales')}</span></Select.Item>
                {(model.effectiveLocales ?? bootstrap?.locales ?? []).map(code => <Select.Item key={code} value={code} textValue={localeName(code, bootstrap?.localeMetadata)}>
                  <LocaleLabel locale={code} metadata={bootstrap?.localeMetadata} />
                </Select.Item>)}
              </Select.Content>
            </Select>}
          </div>} />}</DataView.Toolbar>
        <DataView.Content>{data && <Text size="small" className="text-ui-fg-subtle" role="status">{t('integrity.health.pageCounts', {
          evaluated: data.evaluated,
          matching: data.results.filter(row => row.issues.length > 0 && !row.unavailable).length,
          unavailable: data.results.filter(row => row.unavailable).length,
        })}</Text>}
        {!model ? <Text size="small" className="p-4">{t(search.model ? 'integrity.health.modelUnavailable' : 'integrity.health.none')}</Text>
          : needsLocaleContext ? <Text role="status" size="small" className="p-4 text-center text-ui-fg-subtle">{t('localization.chooseModelLocale')}</Text>
          : health.isPending ? <CollectionSkeleton label={t('integrity.health.loading')} />
          : health.isError ? <ErrorPanel title={t('integrity.health.loadFailed')} error={health.error} retrying={health.isFetching} retry={() => void health.refetch()} />
          : <DataTable.Table emptyState={{ empty: emptyState, filtered: emptyState }} />}
      </DataView.Content>
        <DataView.Footer>{data && ((healthPage?.total?.items ?? 0) > 0 || page > 1) && <DataTable.Pagination translations={paginationLabels(t, t('integrity.health.documentsInScope'))} />}</DataView.Footer>
      </DataView></Page.Main></>
    </DataTable>
    {shown && model && <Drawer open onOpenChange={open => { if (!open) setDetail(undefined) }}>
      <Drawer.Content onCloseAutoFocus={event => {
        const target = detailOpener.current?.isConnected ? detailOpener.current : collectionPicker.current
        if (!target) return
        event.preventDefault()
        target.focus({ preventScroll: true })
      }}>
        <Drawer.Header><Drawer.Title className="wrap-anywhere">{shown.title || shown.id}</Drawer.Title></Drawer.Header>
        <Drawer.Body className="min-h-0">
          <Drawer.Description className="mb-4">{t('integrity.health.findings')}</Drawer.Description>
          {shown.unavailable ? <div className="grid justify-items-start gap-2">
            <Text size="small" role="status">{t('integrity.health.refresh')}</Text>
            <Button type="button" size="sm" variant="secondary" loading={health.isFetching} onClick={() => void health.refetch()}><Icon icon={icons.action.refresh} />{t('common.actions.retry')}</Button>
          </div> : <IntegrityIssues issues={shown.issues} renderAction={issue => {
            const key = integrityFieldKey(issue)
            if (!key) return null
            const hash = `field=${encodeURIComponent(key)}`
            const search = { locale: issue.locale ?? scope.selection, stage }
            const title = t('integrity.health.goToField', { field: displayFieldPath(model.fields, issue.field) })
            return <Button nativeButton={false} render={model.singleton ? <Link to={dashboardRoutes.model} params={{ model: model.id }} search={search} hash={hash}>
              {title}
            </Link> : <Link to={dashboardRoutes.document} params={{ model: model.id, id: shown.id }} search={search} hash={hash}>
              {title}
            </Link>} size="sm" variant="ghost" className="justify-self-start" />
          }} />}
        </Drawer.Body>
        {!shown.unavailable && <Drawer.Footer><Button nativeButton={false} render={model.singleton ? <Link to={dashboardRoutes.model} params={{ model: model.id }} search={{ locale: scope.selection, stage }}>
          <Icon icon={icons.action.openExternal} />{t('common.actions.openDocument')}
        </Link> : <Link to={dashboardRoutes.document} params={{ model: model.id, id: shown.id }} search={{ locale: scope.selection, stage }}>
          <Icon icon={icons.action.openExternal} />{t('common.actions.openDocument')}
        </Link>} size="sm" variant="secondary" /></Drawer.Footer>}
      </Drawer.Content>
    </Drawer>}
  </Page>
}

export function TrashRoute() {
  const { t, i18n } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const client = useDashboardClient()
  const bootstrap = useBootstrap().data
  const queryClient = useQueryClient()
  const search = useSearch({ from: dashboardRoutes.trash })
  const navigate = useNavigate({ from: dashboardRoutes.trash })
  const prompt = useDashboardPrompt()
  const [selection, setSelection] = useState<{ entry: TrashEntry; operation: 'restore' | 'purge'; scope: string }>()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const rowAction = useRef<HTMLButtonElement>(null)
  const collectionPicker = useRef<HTMLButtonElement>(null)
  const page = search.page ?? 1
  const working = search.stage !== 'published'
  const collections = bootstrap?.models.filter(model => supportsTrash(model) && model.access?.trash !== false) ?? []
  useEffect(() => {
    if (bootstrap?.administrator === false && !search.model && collections[0]) {
      void navigate({ search: (previous: typeof search) => ({ ...previous, model: collections[0]!.id, page: 1 }), replace: true })
    }
  }, [bootstrap?.administrator, collections, navigate, search.model])
  const eligibleScope = collections.length > 0 && (search.model
    ? collections.some(model => model.id === search.model)
    : bootstrap?.administrator !== false)
  const result = useQuery({ queryKey: ['dashboard', 'trash', search.model, search.q, page], enabled: working && eligibleScope,
    queryFn: ({ signal }) => client.listTrash({ model: search.model, q: search.q, pagination: { mode: 'page', page, limit: 25, total: true } }, signal) })
  const data = working && eligibleScope && result.isSuccess ? result.data : undefined
  const scope = JSON.stringify([search.stage, search.model, search.q, page])
  const purging = selection?.operation === 'purge'
  const canRestore = (entry: TrashEntry) => collections.some(model => model.id === entry.model && dashboardActions(model).restore)
  const canPurge = (entry: TrashEntry) => bootstrap?.permanentDeletionAllowed === true &&
    collections.some(model => model.id === entry.model && dashboardActions(model).delete)
  const selected = selection && selection.scope === scope && working && eligibleScope && !isUnavailableResource(result.error) &&
    collections.some(model => model.id === selection.entry.model) ? selection.entry : undefined
  const selectedModel = collections.find(model => model.id === selected?.model)
  const open = (entry: TrashEntry, operation: 'restore' | 'purge', opener: HTMLButtonElement | null) => {
    if (operation === 'restore' ? !canRestore(entry) : !canPurge(entry)) return
    rowAction.current = opener
    setError(undefined)
    setSelection({ entry, operation, scope })
  }
  const impact = useQuery({ queryKey: ['dashboard', 'trash', selected?.model, selected?.id, selected?.trashedAt, selection?.operation],
    enabled: Boolean(selected && (!purging || canPurge(selected))),
    queryFn: ({ signal }) => client.previewImpact({ model: selected!.model, id: selected!.id, operation: purging ? 'purge' : 'restore' }, signal) })
  const preview = impact.isSuccess && !isUnavailableResource(error) && (!purging || (selected && canPurge(selected))) ? impact.data : undefined
  const canApply = !busy && !impact.isFetching && (preview?.status === 'ready' || preview?.status === 'warnings')
  const restoreAction = selectedModel?.publishing ? 'trash.restoreDraft' : 'common.actions.restore'
  const performRestore = async () => {
    if (!selected || !canRestore(selected) || !bootstrap?.mutationsAllowed || !canApply || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    try {
      const { data: review, isSuccess } = await impact.refetch()
      if (!isSuccess) return
      if (review?.status !== 'ready' && review?.status !== 'warnings') return

      if (!await prompt(t => ({
        title: t('trash.restoreTitle'),
        description: t(selectedModel?.publishing ? 'trash.confirmRestoreDraft' : 'trash.confirmRestore', { document: selected.title }),
        confirmText: t(restoreAction), confirmIcon: icons.action.restore, cancelText: t('common.actions.cancel'),
      }))) return
      const { model, id, trashedAt, version } = selected
      if (!await client.restoreTrash({ model, id, trashedAt, ...(version !== undefined ? { expectedVersion: version } : {}), impactToken: review.token })) throw new DashboardMessageError('trash.unavailable')
      setSelection(undefined)
      await Promise.all([
        refreshEditorialFeed(queryClient),
        refreshWorkspaceSearch(queryClient),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'trash'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model, id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'content-health', model] }),
      ])
      const locale = selectedModel && selectedModel.localization !== 'none'
        ? selected.locales[0] ?? (selectedModel.effectiveLocales ? selectedModel.effectiveLocales[0] : bootstrap?.locales[0])
        : undefined
      dashboardToast.success(message('trash.restored'), {
        contextAction: {
          label: message('common.actions.openDocument'),
          run: () => navigate({ to: dashboardRoutes.document, params: { model, id },
            search: { stage: 'draft', ...(locale ? { locale } : {}) } }),
        },
      })
    } catch (reason) {
      setError(reason instanceof DashboardRequestError || reason instanceof DashboardMessageError ? reason : message('trash.restoreFailed'))
      if (!isUnavailableResource(reason)) void impact.refetch()
    }
    finally { inFlight.current = false; setBusy(false) }
  }
  const performPurge = async () => {
    const review = preview
    if (!selected || !canPurge(selected) || !canApply || inFlight.current || !review) return
    const { model, id, trashedAt, version } = selected
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    try {
      if (!await prompt(t => ({ title: t('trash.confirmDelete'),
        description: t('trash.confirmPurgeDocument', { document: selected.title }),
        confirmText: t('trash.deletePermanently'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
      await client.purgeTrash({ model, id, trashedAt, impactToken: review.token, ...(version !== undefined ? { expectedVersion: version } : {}) })
      setSelection(undefined)
      dashboardToast.success(message('trash.deleted'))
      await Promise.all([
        refreshEditorialFeed(queryClient),
        refreshWorkspaceSearch(queryClient),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'trash'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model, id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', model, id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'revisions', model, id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'comments', model, id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'content-health', model] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity', model, id] }),
        queryClient.invalidateQueries({ queryKey: mediaUsageKey }),
      ])
    } catch (reason) {
      setError(reason instanceof DashboardRequestError ? reason : message('trash.deleteFailed'))
      void impact.refetch()
    } finally { inFlight.current = false; setBusy(false) }
  }
  const modelLabel = (name: string) => bootstrap?.models.find(model => model.id === name)?.label ?? name
  const localeList = (codes: readonly string[]) => new Intl.ListFormat(i18n.language).format(codes.map(code => localeName(code, bootstrap?.localeMetadata)))
  const trashPage = data && data.pagination !== false && data.pagination.mode === 'page' ? data.pagination : undefined
  const rows = data?.results.filter(entry => collections.some(model => model.id === entry.model)) ?? []
  const table = useDataTable<TrashEntry>({
    perspectives: { id: 'content.trash' },
    data: rows, getRowId: row => `${row.model}/${row.id}`, rowCount: trashPage?.total?.items ?? rows.length,
    pagination: { state: { pageIndex: (trashPage?.page ?? page) - 1, pageSize: trashPage?.limit ?? 25 }, onPaginationChange: next => void navigate({ search: { ...search, page: next.pageIndex + 1 }, state: true }) },
    search: { state: search.q ?? '', debounce: 300, onSearchChange: q => void navigate({ search: { ...search, q, page: 1 }, state: true, replace: true }) },
    autoResetPageIndex: false,
    filters: [{ id: 'model', label: t('trash.filterCollection'), type: 'select', options: [
      ...(search.model && !eligibleScope ? [{ value: search.model, label: t('trash.unavailableCollection'), disabled: true }] : []),
      ...collections.map(model => ({ value: model.id, label: model.labels?.plural ?? model.label })),
    ] }],
    filtering: { state: search.model ? { model: search.model } : {}, onFilteringChange: next =>
      void navigate({ search: (previous: typeof search) => ({ ...previous, model: collections.find(model => model.id === next.model)?.id, page: 1 }), state: true }) },
    columns: [
      trashColumns.accessor('title', { header: t('collections.table.document'), enableHiding: false, cell: ({ row }) => <div className="grid min-w-0 justify-items-start gap-0.5">
        {canRestore(row.original) ? <Button type="button" size="sm" variant="ghost" aria-haspopup="dialog"
          className="h-auto max-w-full justify-start whitespace-normal text-start wrap-anywhere"
          onClick={event => open(row.original, 'restore', event.currentTarget)}>{row.original.title}</Button> : row.original.title}
        {row.original.title !== row.original.id && <Text size="xsmall" className="px-2 text-ui-fg-subtle wrap-anywhere">{row.original.id}</Text>}
      </div> }),
      ...(search.model ? [] : [trashColumns.accessor('model', { header: t('common.content.collection'), cell: ({ getValue }) => modelLabel(getValue()) })]),
      trashColumns.accessor('trashedAt', { header: t('trash.movedAt'), cell: ({ getValue }) => <time dateTime={getValue()} className="whitespace-nowrap">{formatDate(getValue(), i18n.language)}</time> }),
      trashColumns.accessor('actorId', { header: t('trash.movedBy'), cell: ({ getValue }) => <span className="wrap-anywhere">{getValue() ?? t('common.actions.blank')}</span> }),
      trashColumns.accessor('locales', { header: t('trash.localesColumn'), cell: ({ getValue }) => localeList(getValue()) || t('common.actions.blank') }),
      trashColumns.display({ id: 'actions', header: '', enableHiding: false, cell: ({ row }) => <TrashRowActions entry={row.original} restoreAllowed={canRestore(row.original)} purgeAllowed={canPurge(row.original)} onOpen={open} /> }),
    ],
  })
  const emptyState = { heading: t(page > 1 || (trashPage?.total?.items ?? 0) > 0 ? 'trash.noDocumentsOnPage' : search.model || search.q?.trim() ? 'trash.noMatches' : 'trash.empty') }
  return <Page>
    <DataTable instance={table}>
      <><Page.Header><div className="min-w-0"><Page.Title>{t('trash.title')}</Page.Title><Page.Description>{t('trash.description')}</Page.Description></div></Page.Header>
      <Page.Main className="grow"><DataView>
        <DataView.Toolbar>{working && collections.length > 0 && <CollectionToolbar
          searchLabel={eligibleScope ? t('trash.search') : undefined}
          refreshing={result.isFetching && !result.isPending}
          views={<DataTable.Perspectives />} filterTriggerRef={collectionPicker} />}</DataView.Toolbar>
        <DataView.Content>
        {!working ? <Text size="small" className="p-4">{t('trash.workingOnly')}</Text>
          : !eligibleScope ? <Text size="small" className="p-4">{t(search.model ? 'trash.unavailableCollection' : 'trash.noCollections')}</Text>
          : result.isPending ? <CollectionSkeleton label={t('trash.loading')} />
          : result.isError ? <ErrorPanel title={t('trash.loadFailed')} error={result.error} retrying={result.isFetching} retry={() => void result.refetch()} />
          : <DataTable.Table emptyState={{ empty: emptyState, filtered: emptyState }} />}
      </DataView.Content>
        <DataView.Footer>{data && ((trashPage?.total?.items ?? 0) > 0 || page > 1) && <DataTable.Pagination translations={paginationLabels(t, t('collections.table.pagination.results'))} />}</DataView.Footer>
      </DataView></Page.Main></>
    </DataTable>
    {selected && <Drawer open onOpenChange={open => { if (!open && !busy) setSelection(undefined) }}>
      <Drawer.Content onCloseAutoFocus={event => {
        const target = rowAction.current?.isConnected ? rowAction.current : collectionPicker.current
        if (!target) return
        event.preventDefault()
        target.focus({ preventScroll: true })
      }}>
        <Drawer.Header>
          <Drawer.Title className="wrap-anywhere">{selected.title}</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="grid min-h-0 content-start gap-4">
          <Drawer.Description>{purging ? t('trash.deletionPreview') : t('trash.restorePreview')}</Drawer.Description>
          <div className="justify-self-start"><StatusBadge color="grey">{t('trash.inTrash')}</StatusBadge></div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 text-sm [&>dt]:text-ui-fg-subtle [&>dd]:wrap-anywhere">
            <dt>{t('common.content.collection')}</dt><dd>{modelLabel(selected.model)}</dd>
            <dt>{t('collections.table.documentId')}</dt><dd>{selected.id}</dd>
            <dt>{t('trash.movedAt')}</dt><dd><time dateTime={selected.trashedAt}>{formatDate(selected.trashedAt, i18n.language)}</time></dd>
            {selected.actorId && <><dt>{t('trash.movedBy')}</dt><dd>{selected.actorId}</dd></>}
            {selected.locales.length > 0 && <><dt>{t('trash.localesColumn')}</dt><dd>{localeList(selected.locales)}</dd></>}
          </dl>
          <section aria-labelledby="trash-impact-heading" className="grid min-w-0 gap-2 border-t border-ui-border-base pt-4">
            <Heading id="trash-impact-heading" level="h3">{t('integrity.savedImpact')}</Heading>
            {purging && !canPurge(selected) ? <Text size="small">{t('trash.deletionUnavailable')}</Text>
              : impact.isPending ? <Text size="small" role="status">{t(purging ? 'trash.checkingDeletion' : 'trash.checkingRestore')}</Text>
              : impact.isError ? <>
                <Text size="small">{t(purging ? 'trash.deletionPreviewUnavailable' : 'trash.restorePreviewUnavailable')}</Text>
                <InlineError error={impact.error} retrying={impact.isFetching} retry={() => void impact.refetch()} />
              </> : preview && <>
                <div role="status" className="justify-self-start"><ImpactStatus status={preview.status} /></div>
                {!purging && <Text size="small">{t(selectedModel?.publishing ? 'trash.restoreDescription' : 'trash.restoreWithoutPublishing')}</Text>}
                {preview.locales.length > 0 && <Text size="small" className="text-ui-fg-subtle">{t('integrity.affectedLocales', { locales: localeList(preview.locales) })}</Text>}
                <IntegrityIssues issues={preview.issues} />
                {purging && preview.permanentDeletion && <dl className="grid gap-1 text-sm">
                  <dt className="text-sm">{t('trash.removedData')}</dt>
                  <dd>{t('trash.draftScope', { count: preview.locales.length })}</dd>
                  <dd>{t('trash.historyCounts', { revisions: preview.permanentDeletion.revisions, checkpoints: preview.permanentDeletion.checkpoints })}</dd>
                  <dd>{t('trash.commentCounts', { comments: preview.permanentDeletion.comments, threads: preview.permanentDeletion.threads })}</dd>
                  <dt className="mt-2 text-sm">{t('trash.retainedData')}</dt>
                  <dd>{t('trash.retainedDescription')}</dd>
                  {!!preview.permanentDeletion.historicalReferences && <dd>{t('trash.historicalImpact', { count: preview.permanentDeletion.historicalReferences })}</dd>}
                </dl>}
                {purging && preview.dependencies.length > 0 && <section className="grid min-w-0 gap-1">
                  <Heading level="h3">{t('integrity.blockingDependencies')}</Heading>
                  <ul className="divide-y divide-ui-border-base">
                    {preview.dependencies.map((entry, index) => {
                      const source = bootstrap?.models.find(model => model.id === entry.sourceModel)
                      const canOpen = source && !source.upload && !entry.sourceTrashed && entry.available !== false && modelInPerspective(source, entry.stage)
                      return <li key={JSON.stringify([entry.sourceModel, entry.sourceId, entry.path, entry.locale, index])} className="grid min-w-0 gap-1 py-2">
                        {source ? <>
                          <Text size="small" className="wrap-anywhere">{entry.sourceTitle}</Text>
                          <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle">{source.label} · {entry.path} · {entry.locale ? localeName(entry.locale, bootstrap?.localeMetadata) : t('common.status.shared')} · {t(entry.sourceTrashed ? 'trash.inTrash' : entry.stage === 'published' ? 'common.status.published' : 'integrity.workingScope')}</Text>
                        </> : <Text size="small">{t('integrity.unavailable')}</Text>}
                        {canOpen && <Button nativeButton={false} render={source.singleton ? <Link to={dashboardRoutes.model} params={{ model: source.id }} search={{ locale: entry.locale, stage: entry.stage }}>
                          <Icon icon={icons.action.openExternal} />{t('common.actions.openDocument')}
                        </Link> : <Link to={dashboardRoutes.document} params={{ model: source.id, id: entry.sourceId }} search={{ locale: entry.locale, stage: entry.stage }}>
                          <Icon icon={icons.action.openExternal} />{t('common.actions.openDocument')}
                        </Link>} size="sm" variant="ghost" className="justify-self-start" />}
                      </li>
                    })}
                  </ul>
                  {preview.dependencies.length === 25 && <Text size="xsmall" className="text-ui-fg-subtle">{t('integrity.blockerLimit')}</Text>}
                </section>}
              </>}
            {!purging && !bootstrap?.mutationsAllowed && <Text size="small" className="text-ui-fg-subtle">{t('trash.restoreReadOnly')}</Text>}
            {error !== undefined && <Text size="small" role="alert" className="wrap-anywhere text-ui-fg-error">{messageText(t, error)}</Text>}
          </section>
        </Drawer.Body>
        <Drawer.Footer>{purging
          ? <Button type="button" variant="destructive" loading={busy} disabled={!canPurge(selected) || !canApply}
            onClick={() => void performPurge()}><Icon icon={icons.action.delete} />{t('trash.deletePermanently')}</Button>
          : <Button type="button" loading={busy} disabled={!bootstrap?.mutationsAllowed || !canApply}
            onClick={() => void performRestore()}><Icon icon={icons.action.restore} />{t(restoreAction)}</Button>}
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>}
  </Page>
}

function TrashRowActions({ entry, restoreAllowed, purgeAllowed, onOpen }: {
  restoreAllowed: boolean
  entry: TrashEntry
  purgeAllowed: boolean
  onOpen(entry: TrashEntry, operation: 'restore' | 'purge', opener: HTMLButtonElement | null): void
}) {
  const { t } = useTranslation('dashboard')
  const trigger = useRef<HTMLButtonElement>(null)
  const openingDrawer = useRef(false)
  if (!restoreAllowed && !purgeAllowed) return null
  const inspect = (operation: 'restore' | 'purge') => {
    openingDrawer.current = true
    onOpen(entry, operation, trigger.current)
  }
  return <DropdownMenu>
    <DropdownMenu.Trigger asChild><IconButton ref={trigger} type="button" size="small" variant="ghost" aria-label={t('trash.documentActions', { document: entry.title })}>
      <Icon icon={icons.control.menu} />
    </IconButton></DropdownMenu.Trigger>
    <DropdownMenu.Content align="end" className="overflow-y-auto p-1.5 [&_[role^=menuitem]]:min-h-9 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5"
      onCloseAutoFocus={event => {
        if (!openingDrawer.current) return
        openingDrawer.current = false
        event.preventDefault()
      }}>
      {restoreAllowed && <DropdownMenu.Item disabled={entry.recordCapabilities?.restore === false} onSelect={() => inspect('restore')}><Icon icon={icons.action.preview} />{t('trash.inspect')}</DropdownMenu.Item>}
      {purgeAllowed && <>
        <DropdownMenu.Separator />
        <DropdownMenu.Item className="text-ui-fg-error" onSelect={() => inspect('purge')}><Icon icon={icons.action.delete} />{t('trash.deletePermanently')}</DropdownMenu.Item>
      </>}
    </DropdownMenu.Content>
  </DropdownMenu>
}

function displayFieldPath(fields: readonly import('aonida/contracts/dashboard').DashboardField[], path: string): string {
  const cleanPath = path.replace(/\[\d+\]/g, '[]')
  for (const field of fields) {
    if (field.path === cleanPath) return field.label ?? field.name
    if (cleanPath.startsWith(`${field.path}.`) || cleanPath.startsWith(`${field.path}[]`)) {
      return displayFieldPath([...field.fields ?? [], ...field.blocks?.flatMap(block => block.fields) ?? []], cleanPath)
    }
  }
  return path
}
