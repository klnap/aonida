import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { DataView } from 'aonida/dashboard/layouts/data-view.js'
import { IconButton, Icon, Alert, AlertDescription, AlertTitle, Badge, Button, Checkbox, Collapsible, CollapsibleContent, CollapsibleTrigger, Drawer, DropdownMenu, Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet, Input, RadioGroup, Select, Text, Popover, ScrollArea, Tabs } from 'aonida/ui'
import { InjectionZone } from 'aonida/dashboard/extensions/injection-zone.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { ColumnSort } from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'
import { inferDirection } from '@aonida/modules/browser'
import type { ContentLocale, ContentLocaleInput, ModelLocalePolicy } from '@aonida/modules/browser'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import { isDashboardMessage, message, messageText } from 'aonida/dashboard/i18n/errors.js'
import type { DashboardMessage } from 'aonida/dashboard/i18n/errors.js'
import { createDataTableColumnHelper, DataTable, useDataTable } from 'aonida/dashboard/components/data-table.js'
import type { DataTableRowData, DataTableRowSelectionState, UseDataTableReturn } from 'aonida/dashboard/components/data-table.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'
import { LocaleFlag } from 'aonida/dashboard/components/locale-flag.js'
import { localeName } from 'aonida/dashboard/components/locale-label.js'
import { bootstrapKey, useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { dashboardModelIcon, DashboardModelIconsContext } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { TableSelectionCommandBar } from 'aonida/dashboard/models/components/selection-command-bar.js'
import { FlagPicker } from './flag-picker.js'
import { LocalePicker } from './locale-picker.js'
import { localeIdentityKey, searchKey, suggestLocaleFlag, validLocaleCode } from './locale-catalogue.js'

const projectLocalizationKey = ['dashboard', 'project-localization'] as const
const allLocales = { mode: 'all' } as const
const noLocales: readonly ContentLocale[] = []
const noModels: DashboardModel[] = []
const localeColumn = createDataTableColumnHelper<ContentLocale>()
const modelColumn = createDataTableColumnHelper<DashboardModel>()
const localeRowId = (locale: ContentLocale) => locale.code
const modelRowId = (model: DashboardModel) => model.id

type LocalizationEditor =
  | { kind: 'add' }
  | { kind: 'edit'; locale: ContentLocale }
  | { kind: 'policy'; model: DashboardModel; revision: number }

export function LocalesSettings() {
  const { t } = useTranslation('dashboard')
  const search = useSearch({ from: dashboardRoutes.settings })
  const navigate = useNavigate({ from: dashboardRoutes.settings })
  const tab = search.tab ?? 'locales'
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const confirm = useDashboardPrompt()
  const toast = useDashboardToast()
  const bootstrap = useBootstrap()
  const icons = useContext(DashboardModelIconsContext)
  const settingsId = useId()
  const query = useQuery({ queryKey: projectLocalizationKey, queryFn: ({ signal }) => client.getProjectLocalization(signal), staleTime: 30_000 })
  const [editor, setEditor] = useState<LocalizationEditor>()
  const [modelPolicyStale, setModelPolicyStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<DashboardMessage | DashboardRequestError>()
  const mutating = useRef(false)
  const openerId = useRef<string | undefined>(undefined)
  const addButton = useRef<HTMLButtonElement>(null)

  const state = query.data
  const locales = state?.locales ?? noLocales
  const defaultLocale = state?.defaultLocale
  const canEdit = state?.initialized === true && bootstrap.data?.mutationsAllowed === true
  const localeRows = useMemo(() => [
    ...locales.filter(locale => locale.code === defaultLocale),
    ...locales.filter(locale => locale.code !== defaultLocale)
      .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '')),
  ], [locales, defaultLocale])
  const models = useMemo(() => bootstrap.data?.models.filter(model => model.localization !== 'none') ?? noModels, [bootstrap.data?.models])
  const localeByCode = useMemo(() => state
    ? new Map(locales.map(locale => [locale.code, locale]))
    : new Map(Object.entries(bootstrap.data?.localeMetadata ?? {})), [state, locales, bootstrap.data?.localeMetadata])
  const policyUses = useMemo(() => {
    const counts = new Map<string, number>()
    for (const selection of state?.modelLocaleSelections ?? []) {
      for (const code of selection.locales) counts.set(code, (counts.get(code) ?? 0) + 1)
    }
    return counts
  }, [state?.modelLocaleSelections])

  function deletionBlocker(locale: ContentLocale): DashboardMessage | undefined {
    if (locale.code === defaultLocale) return message('settings.locales.defaultDeleteBlocker')
    if (locales.length <= 1) return message('settings.locales.lastDeleteBlocker')
    const count = policyUses.get(locale.code)
    if (count) return message('settings.locales.policyDeleteBlocker', { count })
  }

  function showEditor(next: LocalizationEditor, triggerId?: string) {
    if (!canEdit || mutating.current) return
    openerId.current = triggerId
    setError(undefined)
    setModelPolicyStale(false)
    setEditor(next)
  }

  function closeEditor() {
    if (!mutating.current) setEditor(undefined)
  }

  async function refresh(invalidateContent = true) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: projectLocalizationKey }),
      queryClient.invalidateQueries({ queryKey: bootstrapKey }),
      ...(invalidateContent ? ['collection', 'document', 'singleton', 'translations', 'global-search', 'search-references', 'content-health', 'integrity']
        .map(scope => queryClient.invalidateQueries({ queryKey: ['dashboard', scope], refetchType: 'none' })) : []),
    ])
  }

  async function mutate(operation: () => Promise<unknown>, success: DashboardMessage, invalidateContent = true) {
    if (!canEdit || mutating.current) return
    mutating.current = true
    setBusy(true)
    setError(undefined)
    try {
      await operation()
      toast.success(success)
      await refresh(invalidateContent)
      setEditor(undefined)
    } catch (reason) {
      const failure = reason instanceof DashboardRequestError || isDashboardMessage(reason) ? reason : message('settings.locales.saveFailed')
      if (reason instanceof DashboardRequestError && reason.code === 'CONCURRENCY_CONFLICT') {
        if (editor?.kind === 'policy') setModelPolicyStale(true)
        await refresh()
      }
      if (editor) setError(failure)
      toast.error(failure)
    } finally {
      mutating.current = false
      setBusy(false)
    }
  }

  async function changeDefault(locale: ContentLocale) {
    if (!await confirm(t => ({
      title: t('settings.locales.defaultTitle'),
      description: t('settings.locales.defaultDescription', { locale: `${locale.label} (${locale.code})` }),
      confirmText: t('settings.locales.setDefault'), confirmIcon: dashboardIcons.action.favorite,
      cancelText: t('settings.locales.cancel'),
    }))) return
    await mutate(() => client.setDefaultLocale(locale.code), message('settings.locales.defaultSuccess', { locale: locale.label }))
  }

  async function deleteLocale(locale: ContentLocale) {
    const blocker = deletionBlocker(locale)
    if (blocker) {
      toast.error(blocker)
      return
    }
    if (!await confirm(t => ({
      title: t('settings.locales.deleteTitle', { locale: locale.label }),
      description: t('settings.locales.deleteDescription'),
      confirmText: t('settings.locales.delete'), confirmIcon: dashboardIcons.action.delete,
      cancelText: t('settings.locales.cancel'),
      variant: 'danger',
    }))) return
    await mutate(async () => {
      try {
        await client.deleteRegisteredLocale(locale.code)
      } catch (reason) {
        if (reason instanceof DashboardRequestError && !reason.errorReason) {
          if (reason.code === 'LOCALE_IN_USE') throw message('settings.locales.protectedDeleteBlocker')
          if (reason.code === 'DEFAULT_LOCALE_REQUIRED') throw message('settings.locales.defaultDeleteBlocker')
        }
        throw reason
      }
    }, message('settings.locales.deleteSuccess', { locale: locale.label }))
  }

  const policyLabel = (model: DashboardModel) => t(model.localePolicy?.mode === 'selected' ? 'settings.modelLocales.selected' : 'settings.modelLocales.all')
  const modelLabel = (model: DashboardModel) => model.labels?.plural ?? model.label
  const localePage = useLocalizationTablePage(localeRows, localeRowId, locale => [locale.label, locale.code],
    (locale, column) => column === 'code' ? locale.code : locale.label)
  const modelPage = useLocalizationTablePage(models, modelRowId, model => [modelLabel(model), model.label, policyLabel(model)],
    (model, column) => column === 'policy' ? policyLabel(model) : modelLabel(model))

  const localeTable = useDataTable({
    ...localePage,
    perspectives: { id: 'settings.locales' },
    getRowId: localeRowId,
    isLoading: query.isPending,
    columns: [
      localeColumn.select(),
      localeColumn.accessor('label', {
        enableSorting: true,
        header: t('settings.locales.language'),
        cell: ({ row: { original: locale } }) => <div className="flex items-center gap-2.5">
          <LocaleFlag flag={locale.flag} size={20} />
          <bdi>{locale.group && locale.group + ' / '}{locale.label}</bdi>
          {locale.fallback && <Badge color="grey">{t('settings.locales.fallback')} · {locale.fallback}</Badge>}
          {locale.code === defaultLocale && <Badge color="grey">{t('settings.locales.default')}</Badge>}
        </div>,
      }),
      localeColumn.accessor('code', {
        enableSorting: true,
        header: t('settings.locales.codeColumn'),
        cell: ({ getValue }) => <code dir="ltr">{getValue()}</code>,
      }),
      localeColumn.display({
        id: 'actions', size: 96, enableHiding: false,
        header: () => <div className="text-end">{t('settings.locales.actions')}</div>,
        cell: ({ row: { original: locale } }) => {
          if (!canEdit) return null
          const triggerId = `${settingsId}-locale-${locale.code}`
          const blocker = deletionBlocker(locale)
          return <LocalizationActions id={triggerId} label={locale.label} disabled={busy}>
            {afterClose => <>
              <DropdownMenu.Item onSelect={() => afterClose(() => showEditor({ kind: 'edit', locale }, triggerId))}>
                <Icon icon={dashboardIcons.action.edit} />{t('settings.locales.edit')}
              </DropdownMenu.Item>
              {locale.code !== defaultLocale && <DropdownMenu.Item onSelect={() => afterClose(() => void changeDefault(locale))}>
                <Icon icon={dashboardIcons.action.favorite} />{t('settings.locales.setDefault')}
              </DropdownMenu.Item>}
              <DropdownMenu.Separator />
              <DropdownMenu.Group>
                {blocker && <DropdownMenu.Label className="max-w-64 whitespace-normal">{messageText(t, blocker)}</DropdownMenu.Label>}
                <DropdownMenu.Item className="text-ui-fg-error" disabled={Boolean(blocker)}
                  onSelect={() => afterClose(() => void deleteLocale(locale))}>
                  <Icon icon={dashboardIcons.action.delete} />{t('settings.locales.delete')}
                </DropdownMenu.Item>
              </DropdownMenu.Group>
            </>}
          </LocalizationActions>
        },
      }),
    ],
  })

  const modelTable = useDataTable({
    ...modelPage,
    perspectives: { id: 'settings.model-locales' },
    getRowId: modelRowId,
    isLoading: bootstrap.isPending,
    columns: [
      modelColumn.select(),
      modelColumn.accessor(modelLabel, {
        id: 'label', enableSorting: true,
        header: t('settings.modelLocales.model'),
        cell: ({ row: { original: model } }) => {
          const Glyph = dashboardModelIcon(model, icons)
          return <div className="flex items-center gap-2.5">
            <Icon icon={Glyph} size={18} className="text-ui-fg-subtle" />
            <bdi>{model.labels?.plural ?? model.label}</bdi>
          </div>
        },
      }),
      modelColumn.accessor(policyLabel, {
        id: 'policy', enableSorting: true,
        header: t('settings.modelLocales.policy'),
        cell: ({ getValue }) => <span className="text-ui-fg-subtle">{getValue()}</span>,
      }),
      modelColumn.display({
        id: 'locales', header: t('settings.locales.listTitle'),
        cell: ({ row: { original: model } }) => <ModelLocaleFlags model={model.labels?.plural ?? model.label}
          codes={model.effectiveLocales ?? (
            model.localePolicy?.mode === 'selected' ? model.localePolicy.locales : (state ? locales.map(locale => locale.code) : bootstrap.data?.locales ?? [])
          )} locales={localeByCode} />,
      }),
      modelColumn.display({
        id: 'actions', size: 96, enableHiding: false,
        header: () => <div className="text-end">{t('settings.locales.actions')}</div>,
        cell: ({ row: { original: model } }) => {
          if (!canEdit) return null
          const triggerId = `${settingsId}-model-${model.id}`
          return <LocalizationActions id={triggerId} label={model.labels?.plural ?? model.label} disabled={busy}>
            {afterClose => <DropdownMenu.Item onSelect={() => afterClose(() => showEditor({ kind: 'policy', model, revision: 0 }, triggerId))}>
              <Icon icon={dashboardIcons.action.edit} />{t('settings.modelLocales.edit')}
            </DropdownMenu.Item>}
          </LocalizationActions>
        },
      }),
    ],
  })

  const title = editor?.kind === 'policy'
    ? t('settings.modelLocales.editTitle', { model: editor.model.label })
    : editor?.kind === 'edit' ? t('settings.locales.editTitle', { locale: editor.locale.label }) : t('settings.locales.add')

  return <Page><InjectionZone name="settings.before" context={{ view: 'locales' }} />
    <Page.Header><div className="min-w-0"><Page.Title>{t('settings.locales.title')}</Page.Title><Page.Description>{t('settings.locales.description', {
        project: state?.projectName || t('settings.locales.thisProject', { defaultValue: 'this project' }),
        defaultValue: 'Manage content languages and localization policies.',
      })}</Page.Description></div><Page.Controls><>
        {models.some(model => model.id === 'translationGlossary' && model.access?.read !== false) &&
          <Button type="button" variant="secondary" onClick={() => void navigate({ to: dashboardRoutes.model,
            params: { model: 'translationGlossary' }, search: {} })}>{t('localization.glossary.title')}</Button>}
        {tab === 'locales' && <Button ref={addButton} type="button" disabled={!canEdit || busy}
        onClick={() => showEditor({ kind: 'add' })}><Icon icon={dashboardIcons.action.create} />{t('settings.locales.add')}</Button>}</></Page.Controls></Page.Header>
    <Page.Main>
      <Tabs value={tab} onValueChange={value => {
        if (value !== 'locales' && value !== 'model-policies') return
        void navigate({ search: (previous: typeof search) => ({ ...previous, tab: value === 'model-policies' ? value : undefined }),
          resetScroll: false, state: true })
      }} className="gap-4">
        <Tabs.List variant="line" aria-label={t('settings.locales.title')}
          className="w-full justify-start gap-4 border-b border-ui-border-base p-0 group-data-horizontal/tabs:h-10">
          <Tabs.Trigger value="locales" className="flex-none rounded-sm px-2 group-data-horizontal/tabs:after:-bottom-px">
            {t('settings.locales.listTitle')}
          </Tabs.Trigger>
          <Tabs.Trigger value="model-policies" className="flex-none rounded-sm px-2 group-data-horizontal/tabs:after:-bottom-px">
            {t('settings.modelLocales.tab')}
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="locales">
          {query.isError ? <Section><SettingsLoadError title={t('settings.locales.loadFailed')} error={query.error}
            retrying={query.isFetching} retry={() => void query.refetch()} /></Section>
            : <LocalizationTable instance={localeTable} searchLabel={t('settings.locales.search')}
              empty={t(state?.initialized === false ? 'settings.locales.initializeRequired' : 'settings.locales.empty')} />}
        </Tabs.Content>
        <Tabs.Content value="model-policies">
          {bootstrap.isError ? <Section><SettingsLoadError title={t('settings.modelLocales.loadFailed')} error={bootstrap.error}
            retrying={bootstrap.isFetching} retry={() => void bootstrap.refetch()} /></Section>
            : <LocalizationTable instance={modelTable} searchLabel={t('settings.modelLocales.search')}
              empty={t('settings.modelLocales.empty')} />}
        </Tabs.Content>
      </Tabs>
    </Page.Main>
    <Drawer open={editor !== undefined} onOpenChange={open => { if (!open) closeEditor() }}>
      <Drawer.Content onCloseAutoFocus={event => {
        const id = openerId.current
        const target = (id && document.getElementById(id)) || addButton.current
        if (target) {
          event.preventDefault()
          target.focus()
        }
      }}>
        <Drawer.Header>
          <Drawer.Title>{title}</Drawer.Title>
          {editor?.kind === 'edit' && <Drawer.Description className="sr-only">{t('settings.locales.editDescription')}</Drawer.Description>}
        </Drawer.Header>
        {editor?.kind === 'policy' && <ModelLocalePolicyForm key={`${editor.model.id}:${editor.revision}`} model={editor.model} locales={locales}
          defaultLocale={defaultLocale} busy={busy} stale={modelPolicyStale} error={error}
          onCancel={closeEditor} onReload={() => {
            const model = models.find(model => model.id === editor.model.id)
            if (!model) { closeEditor(); return }
            setEditor({ ...editor, model, revision: editor.revision + 1 })
            setModelPolicyStale(false)
            setError(undefined)
          }} onSave={policy => {
            const model = editor.model
            void mutate(() => policy.mode === 'all'
              ? client.resetModelLocalePolicy(model.id, model.localePolicy ?? allLocales)
              : client.setModelLocalePolicy(model.id, policy, model.localePolicy ?? allLocales),
            message('settings.modelLocales.saved', { model: model.label }))
          }} />}
        {editor && editor.kind !== 'policy' && <LocaleForm
          key={editor.kind === 'edit' ? `edit:${editor.locale.code}` : 'add'}
          existing={locales} initial={editor.kind === 'edit' ? editor.locale : undefined} busy={busy} error={error}
          onCancel={closeEditor} onSave={input => {
            const initial = editor.kind === 'edit' ? editor.locale : undefined
            void mutate(
              () => initial ? client.updateLocale(input) : client.registerLocale(input),
              message(initial ? 'settings.locales.updated' : 'settings.locales.registered'),
              !initial || input.label !== undefined || input.direction !== undefined || input.group !== undefined || input.fallback !== undefined,
            )
          }} />}
      </Drawer.Content>
    </Drawer>
  <InjectionZone name="settings.after" context={{ view: 'locales' }} /></Page>
}

function LocalizationActions({ id, label, disabled, children }: {
  id: string
  label: string
  disabled: boolean
  children(afterClose: (action: () => void) => void): ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef<(() => void) | undefined>(undefined)
  return <div className="flex justify-end">
    <DropdownMenu>
      <DropdownMenu.Trigger id={id} ref={trigger} disabled={disabled}
        render={<IconButton type="button" variant="ghost" size="small" aria-label={t('settings.locales.actionsFor', { label })} />}>
        <Icon icon={dashboardIcons.control.menu} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" onCloseAutoFocus={event => {
        const action = pending.current
        pending.current = undefined
        if (!action) return
        event.preventDefault()
        trigger.current?.focus({ preventScroll: true })
        action()
      }}>{children(action => { pending.current = action })}</DropdownMenu.Content>
    </DropdownMenu>
  </div>
}

const settingsPageSize = 20

function useLocalizationTablePage<T>(
  rows: readonly T[],
  getRowId: (row: T) => string,
  searchValues: (row: T) => string[],
  sortValue: (row: T, column: string) => string,
) {
  const { t, i18n } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const [requestedPage, setPageIndex] = useState(0)
  const [sort, setSort] = useState<ColumnSort | null>(null)
  const [selection, setSelection] = useState<DataTableRowSelectionState>({})
  const collator = useMemo(() => new Intl.Collator(i18n.language, { sensitivity: 'base', numeric: true }), [i18n.language])
  const ids = useMemo(() => new Set(rows.map(getRowId)), [rows, getRowId])
  const existingSelection = useMemo(() => Object.fromEntries(
    Object.entries(selection).filter(([id, selected]) => selected && ids.has(id)),
  ), [ids, selection])
  const term = searchKey(query.trim())
  const filtered = term ? rows.filter(row => searchValues(row).some(value => searchKey(value).includes(term))) : rows
  const ordered = sort ? [...filtered].sort((a, b) => {
    const comparison = collator.compare(sortValue(a, sort.id), sortValue(b, sort.id))
    return sort.desc ? -comparison : comparison
  }) : filtered
  const pageIndex = Math.min(requestedPage, Math.max(0, Math.ceil(ordered.length / settingsPageSize) - 1))
  const start = pageIndex * settingsPageSize

  useEffect(() => {
    if (requestedPage !== pageIndex) setPageIndex(pageIndex)
  }, [pageIndex, requestedPage])
  useEffect(() => {
    if (Object.keys(existingSelection).length !== Object.keys(selection).length) setSelection(existingSelection)
  }, [selection, existingSelection])

  return {
    data: ordered.slice(start, start + settingsPageSize),
    rowCount: ordered.length,
    search: { state: query, debounce: 0, onSearchChange: setQuery },
    sorting: { state: sort, onSortingChange: setSort },
    rowSelection: { state: existingSelection, onRowSelectionChange: setSelection },
    commands: [{ label: t('collections.selection.deselect'), shortcut: 'Escape', action: () => setSelection({}) }],
    pagination: {
      state: { pageIndex, pageSize: settingsPageSize },
      onPaginationChange: (page: { pageIndex: number }) => setPageIndex(page.pageIndex),
    },
  }
}

function LocalizationTable<T extends DataTableRowData>({ instance, searchLabel, empty }: {
  instance: UseDataTableReturn<T>
  searchLabel: string
  empty: string
}) {
  const { t } = useTranslation('dashboard')
  return <DataView aria-busy={instance.options.isLoading}>
    <DataTable instance={instance}>
      <DataView.Toolbar>
        <div className="w-full sm:max-w-xs"><DataTable.Search aria-label={searchLabel} /></div><DataTable.Perspectives />
      </DataView.Toolbar>
      <DataView.Content><DataTable.Table emptyState={{ empty: { heading: empty }, filtered: { heading: t('collections.table.noMatches') } }} /></DataView.Content>
      <DataView.Footer>
      {!instance.options.isLoading && <DataTable.Pagination translations={{
        of: t('collections.table.pagination.of'),
        results: t('collections.table.pagination.results'),
        pages: t('collections.table.pagination.pages'),
        prev: t('collections.table.pagination.previous'),
        next: t('collections.table.pagination.next'),
      }} />}
    <TableSelectionCommandBar instance={instance} selectedLabel={count => t('collections.selection.selected', { count })} />
      </DataView.Footer>
    </DataTable>
  </DataView>
}

function ModelLocaleFlags({ model, codes, locales }: {
  model: string
  codes: readonly string[]
  locales: ReadonlyMap<string, { label?: string; flag?: string }>
}) {
  const { t } = useTranslation('dashboard')
  if (!codes.length) return <span className="text-ui-fg-subtle">{t('settings.modelLocales.noLocales')}</span>
  const visible = codes.slice(0, 3)
  const remaining = codes.length - visible.length
  return <Popover>
    <Popover.Trigger asChild>
      <Button type="button" variant="ghost" size="sm" className="-ms-2 gap-1.5 px-2"
        aria-label={t('settings.modelLocales.viewLocales', { model })}>
        <span className="flex -space-x-1 rtl:space-x-reverse">
          {visible.map(code => <span key={code} className="flex rounded-full bg-ui-bg-base ring-1 ring-ui-bg-base">
            <LocaleFlag flag={locales.get(code)?.flag} size={18} />
          </span>)}
        </span>
        {remaining > 0 && <span className="text-xs tabular-nums text-ui-fg-subtle">+{remaining}</span>}
      </Button>
    </Popover.Trigger>
    <Popover.Content align="start" className="max-w-(--available-width) gap-3">
      <Text size="small" className="font-medium">{t('settings.modelLocales.viewLocales', { model })}</Text>
      <ScrollArea className="max-h-[min(16rem,calc(var(--available-height)-4rem))]"
        viewportProps={{ tabIndex: 0, 'aria-label': t('settings.locales.listTitle') }}>
        <ul className="grid gap-2">
          {codes.map(code => <li key={code} className="flex items-center gap-2">
            <LocaleFlag flag={locales.get(code)?.flag} size={18} />
            <bdi className="min-w-0 flex-1 wrap-anywhere">{locales.get(code)?.label ?? code}</bdi>
            <code dir="ltr" className="text-xs text-ui-fg-subtle">{code}</code>
          </li>)}
        </ul>
      </ScrollArea>
    </Popover.Content>
  </Popover>
}

function SettingsLoadError({ title, error, retry, retrying }: { title: string; error: unknown; retry(): void; retrying: boolean }) {
  const { t } = useTranslation('dashboard')
  return <div className="p-4 sm:px-6">
    <Alert className="text-ui-fg-error">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <AlertTitle>{title}</AlertTitle>
          {error instanceof DashboardRequestError && <AlertDescription>{messageText(t, error)}</AlertDescription>}
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={retry} loading={retrying}><Icon icon={dashboardIcons.action.refresh} />{t('common.actions.retry')}</Button>
      </div>
    </Alert>
  </div>
}

function ModelLocalePolicyForm({ model, locales, defaultLocale, busy, stale, error, onCancel, onReload, onSave }: {
  model: DashboardModel
  locales: readonly ContentLocale[]
  defaultLocale: string | undefined
  busy: boolean
  stale: boolean
  error: DashboardMessage | DashboardRequestError | undefined
  onCancel(): void
  onReload(): void
  onSave(policy: ModelLocalePolicy): void
}) {
  const { t } = useTranslation('dashboard')
  const id = useId()
  const initial = model.localePolicy ?? allLocales
  const policyFormDefaults: { mode: ModelLocalePolicy['mode'] } = { mode: initial.mode }
  const policyForm = useAppForm({ defaultValues: { selected: new Set(initial.mode === 'selected' ? initial.locales : []), ...policyFormDefaults } })
  const modeField = useField({ form: policyForm, name: 'mode' })
  const mode = modeField.state.value
  const selectedField = useField({ form: policyForm, name: 'selected' })
  const selected = selectedField.state.value
  const selectedCodes = locales.filter(locale => selected.has(locale.code)).map(locale => locale.code)
  const defaultExcluded = mode === 'selected' && defaultLocale !== undefined && !selectedCodes.includes(defaultLocale)
  const invalid = mode === 'selected' && selectedCodes.length === 0

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || stale || invalid) return
    onSave(mode === 'all' ? allLocales : { mode: 'selected', locales: selectedCodes.sort() })
  }

  return <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
    <Drawer.Body className="grid content-start gap-5">
      <Drawer.Description>{t('settings.modelLocales.editDescription')}</Drawer.Description>
      <RadioGroup aria-label={t('settings.modelLocales.policy')} disabled={busy || stale} value={mode}
        onValueChange={value => { if (value === 'all' || value === 'selected') modeField.handleChange(value) }}>
        {(['all', 'selected'] as const).map(policy => <FieldLabel key={policy} htmlFor={`${id}-${policy}`}>
          <Field orientation="horizontal" className="rounded-lg border border-ui-border-base py-3 [&:has([data-checked])]:bg-ui-bg-base-hover">
            <RadioGroup.Item id={`${id}-${policy}`} value={policy} aria-labelledby={`${id}-${policy}-label`} aria-describedby={`${id}-${policy}-help`} />
            <FieldContent>
              <span id={`${id}-${policy}-label`}>{t(`settings.modelLocales.${policy}`)}</span>
              <FieldDescription id={`${id}-${policy}-help`}>{t(`settings.modelLocales.${policy}Help`)}</FieldDescription>
            </FieldContent>
          </Field>
        </FieldLabel>)}
      </RadioGroup>
      {mode === 'selected' && <FieldSet disabled={busy || stale} className="gap-1">
        <FieldLegend variant="label">{t('settings.modelLocales.choose')}</FieldLegend>
        {locales.map(locale => <FieldLabel key={locale.code} className="w-full cursor-pointer items-center rounded-md px-2 py-2 hover:bg-ui-bg-subtle">
          <Checkbox checked={selected.has(locale.code)} disabled={busy || stale} onCheckedChange={checked => {
            selectedField.handleChange(current => {
              const next = new Set(current)
              if (checked === true) next.add(locale.code)
              else next.delete(locale.code)
              return next
            })
          }} />
          <LocaleFlag flag={locale.flag} size={18} />
          <bdi className="min-w-0 flex-1 wrap-anywhere">{locale.group && locale.group + ' / '}{locale.label}</bdi>
          <code dir="ltr" className="shrink-0 text-xs font-normal text-ui-fg-subtle">{locale.code}</code>
        </FieldLabel>)}
        {invalid && <FieldDescription role="alert">{t('settings.modelLocales.selectAtLeastOne')}</FieldDescription>}
      </FieldSet>}
      {defaultExcluded && <Alert variant="warning"><Text size="small">{t('settings.modelLocales.defaultExcluded')}</Text></Alert>}
      {mode === 'selected' && <FieldDescription>{t('settings.modelLocales.restrictionWarning')}</FieldDescription>}
      {error && <Alert className="text-ui-fg-error" role="status"><Text size="small">{messageText(t, error)}</Text></Alert>}
      {stale && <Alert variant="warning"><div className="grid gap-2">
        <Text role="alert" size="small">{t('settings.modelLocales.stale')}</Text>
        <Button type="button" size="sm" variant="secondary" onClick={onReload}><Icon icon={dashboardIcons.action.restore} />{t('settings.modelLocales.reload')}</Button>
      </div></Alert>}
    </Drawer.Body>
    <Drawer.Footer>
      <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>{t('settings.locales.cancel')}</Button>
      <Button type="submit" loading={busy} disabled={stale || invalid}><Icon icon={dashboardIcons.action.save} />{t('settings.modelLocales.save')}</Button>
    </Drawer.Footer>
  </form>
}

function LocaleForm({ existing, initial, busy, error, onCancel, onSave }: {
  existing: readonly ContentLocale[]
  initial: ContentLocale | undefined
  busy: boolean
  error: DashboardMessage | DashboardRequestError | undefined
  onCancel(): void
  onSave(input: ContentLocaleInput): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const id = useId()
  const formDefaults: { preset: string | null; codeOverride: string | undefined; labelOverride: string | undefined; flagOverride: string | null | undefined } = { preset: null, codeOverride: undefined, labelOverride: undefined, flagOverride: undefined }
  const form = useAppForm({ defaultValues: { group: initial?.group ?? '', fallback: initial?.fallback ?? '', direction: initial?.direction, ...formDefaults } })
  const presetField = useField({ form, name: 'preset' })
  const preset = presetField.state.value
  const codeOverrideField = useField({ form, name: 'codeOverride' })
  const codeOverride = codeOverrideField.state.value
  const labelOverrideField = useField({ form, name: 'labelOverride' })
  const labelOverride = labelOverrideField.state.value
  const directionField = useField({ form, name: 'direction' })
  const direction = directionField.state.value
  const flagOverrideField = useField({ form, name: 'flagOverride' })
  const flagOverride = flagOverrideField.state.value
  const groupField = useField({ form, name: 'group' })
  const group = groupField.state.value
  const fallbackField = useField({ form, name: 'fallback' })
  const fallback = fallbackField.state.value
  const code = initial?.code ?? codeOverride ?? preset ?? ''
  const canonical = initial ? code : validLocaleCode(code)
  const duplicate = !initial && canonical !== undefined && existing.some(item => localeIdentityKey(item.code) === localeIdentityKey(canonical))
  const codeError = duplicate ? t('settings.locales.alreadyExists') : undefined
  const label = labelOverride ?? initial?.label ?? (canonical ? localeName(canonical, undefined, i18n.language) : '')
  const flag = flagOverride !== undefined ? flagOverride : initial ? initial.flag ?? null : suggestLocaleFlag(canonical ?? '')
  const savedLabel = label.trim()
  const labelError = labelOverride !== undefined && !savedLabel
    ? t('settings.locales.displayNameRequired', { defaultValue: 'Enter a display name.' }) : undefined
  const valid = (initial !== undefined || preset !== null) && canonical !== undefined &&
    !duplicate && savedLabel.length > 0 && savedLabel.length <= 120

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !valid || !canonical) return
    const savedDirection = direction ?? inferDirection(canonical)
    onSave(initial ? {
      code: canonical,
      ...(savedLabel !== initial.label && { label: savedLabel }),
      ...(savedDirection !== initial.direction && { direction: savedDirection }),
      ...(group.trim() !== (initial.group ?? '') && { group: group.trim() || null }),
      ...(fallback !== (initial.fallback ?? '') && { fallback: fallback || null }),
      ...(flagOverride !== undefined && { flag }),
    } : { code: canonical, label: savedLabel, direction: savedDirection, flag, group: group.trim() || null, fallback: fallback || null })
  }

  const metadataFields = <>
    <Field className="gap-2" data-invalid={Boolean(labelError)}>
      <FieldLabel htmlFor={`${id}-label`}>{t('settings.locales.label')}</FieldLabel>
      <Input id={`${id}-label`} value={label} maxLength={120} disabled={busy} dir="auto"
        aria-invalid={Boolean(labelError)} aria-describedby={labelError ? `${id}-label-error` : undefined}
        onChange={event => labelOverrideField.handleChange(event.target.value)} placeholder={t('settings.locales.defaultLabelExample')} />
      {labelError && <FieldError id={`${id}-label-error`}>{labelError}</FieldError>}
    </Field>
    <Field className="gap-2">
      <FieldLabel htmlFor={id + '-group'}>{t('settings.locales.group')}</FieldLabel>
      <Input id={id + '-group'} value={group} maxLength={120} disabled={busy} onChange={event => groupField.handleChange(event.target.value)} />
    </Field>
    <Field className="gap-2">
      <FieldLabel htmlFor={id + '-fallback'}>{t('settings.locales.fallback')}</FieldLabel>
      <Select value={fallback || '_'} onValueChange={value => fallbackField.handleChange(value === '_' ? '' : value ?? '')} disabled={busy}>
        <Select.Trigger id={id + '-fallback'}><Select.Value>{fallback || t('settings.locales.noFallback')}</Select.Value></Select.Trigger>
        <Select.Content>
          <Select.Item value="_">{t('settings.locales.noFallback')}</Select.Item>
          {existing.filter(item => item.code !== canonical).map(item =>
            <Select.Item key={item.code} value={item.code}>{item.label} · {item.code}</Select.Item>)}
        </Select.Content>
      </Select>
      <FieldDescription>{t('settings.locales.routingHelp')}</FieldDescription>
    </Field>
    <FlagPicker flag={flag} disabled={busy} onChange={flagOverrideField.handleChange} />
  </>

  return <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
    <Drawer.Body>
      {!initial && <Drawer.Description className="sr-only">{t('settings.locales.addDescription')}</Drawer.Description>}
      <FieldGroup className="gap-5">
        {initial ? <>
          <Field className="gap-2">
            <FieldLabel htmlFor={`${id}-code`}>{t('settings.locales.code')}</FieldLabel>
            <Input id={`${id}-code`} value={code} readOnly dir="ltr" />
          </Field>
          {metadataFields}
        </> : <LocalePicker code={code} registered={existing.map(item => item.code)} disabled={busy}
          error={codeError} preset={{ selection: preset, onSelect: presetField.handleChange }}
          onChange={value => codeOverrideField.handleChange(value === preset ? undefined : value)}>
          {metadataFields}
        </LocalePicker>}
        {initial && <Collapsible>
          <CollapsibleTrigger render={<Button type="button" variant="ghost" className="group -ms-2 gap-2 px-2 text-ui-fg-subtle" />}>
            <Icon icon={dashboardIcons.control.caretDown} className="group-data-panel-open:rotate-180" />
            {t('settings.locales.advanced')}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Field className="mt-2 gap-2">
              <FieldLabel htmlFor={`${id}-direction`}>{t('settings.locales.direction')}</FieldLabel>
              <Select value={direction ?? initial.direction} onValueChange={value => {
                if (value === 'ltr' || value === 'rtl') directionField.handleChange(value)
              }} disabled={busy}>
                <Select.Trigger id={`${id}-direction`} aria-describedby={`${id}-direction-help`}>
                  <Select.Value>{t((direction ?? initial.direction) === 'rtl' ? 'settings.locales.rightToLeft' : 'settings.locales.leftToRight')}</Select.Value>
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="ltr">{t('settings.locales.leftToRight')}</Select.Item>
                  <Select.Item value="rtl">{t('settings.locales.rightToLeft')}</Select.Item>
                </Select.Content>
              </Select>
              <FieldDescription id={`${id}-direction-help`}>{t('settings.locales.directionHelp')}</FieldDescription>
            </Field>
          </CollapsibleContent>
        </Collapsible>}
        {error && <Alert className="text-ui-fg-error" role="status"><Text size="small">{messageText(t, error)}</Text></Alert>}
      </FieldGroup>
    </Drawer.Body>
    <Drawer.Footer>
      <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>{t('settings.locales.cancel')}</Button>
      <Button type="submit" loading={busy} disabled={!valid}>
        {initial ? <Icon icon={dashboardIcons.action.save} /> : <Icon icon={dashboardIcons.action.create} />}{t(initial ? 'settings.locales.save' : 'settings.locales.add')}
      </Button>
    </Drawer.Footer>
  </form>
}
