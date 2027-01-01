import { IconButton, Icon, Switch, Label, DropdownMenu, RadioGroup, Select, Table, TableHeader, TableRow, TableHead, TableBody, TableCell, FocusModal, Badge, Button, Input, SearchInput, Tabs, Container, Heading, Text, Empty, EmptyDescription, EmptyHeader, EmptyTitle, Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from 'aonida/ui'
import type { DashboardActionIcon } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { message } from 'aonida/dashboard/i18n/errors.js'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ColumnSort } from '@tanstack/react-table'
import type { DataTableRowSelectionState } from 'aonida/dashboard/components/data-table.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { DataTable } from 'aonida/dashboard/components/data-table.js'
import { createDataTableColumnHelper } from 'aonida/dashboard/components/data-table.js'
import { useDataTable } from 'aonida/dashboard/components/data-table.js'
import { Page } from 'aonida/dashboard/layouts/page.js'
import { dashboardTokens } from 'aonida/dashboard/playground/tokens.js'
import { VirtualList } from 'aonida/dashboard/components/virtual-collection.js'
import { DropHandle, DropZone } from 'aonida/dashboard/components/drop-surface.js'
import { ReorderableList } from 'aonida/dashboard/components/reorderable.js'
import { DocumentToolbar, DocumentStatus, FieldActions, FieldLayout, PageHeading, PublicationAction } from 'aonida/dashboard/models/components/editorial-components.js'
import { ErrorPanel } from 'aonida/dashboard/components/dashboard-states.js'
import { CollectionLayout, CollectionSkeleton, CollectionToolbar } from 'aonida/dashboard/models/components/collection-surface.js'
import { TableSelectionCommandBar } from 'aonida/dashboard/models/components/selection-command-bar.js'
import { SavedViews } from 'aonida/dashboard/models/components/saved-views.js'
import { FormProvider, useForm } from 'react-hook-form'
import { FieldFocusModal, LocalizationFields, TranslationsModal } from 'aonida/dashboard/models/components/model-form.js'
import type { DashboardModel, FilterCondition, FilterExpression } from 'aonida/contracts/dashboard'
import { filterGroups, filterOperators, prependFilterConditions } from 'aonida/contracts/dashboard'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import { workspacePreferenceScope } from 'aonida/dashboard/workspace/workspace-preferences.js'
import { allLocaleOption } from 'aonida/dashboard/workspace/locale-scope.js'
import { PlaygroundControls, PlaygroundForms } from 'aonida/dashboard/playground/ui-playground-controls.js'
import { PlaygroundNavigation, PlaygroundOverlays } from 'aonida/dashboard/playground/ui-playground-interactions.js'
import { EditorialFixturePatterns } from './ui-playground-fixtures.js'

const panels = ['foundations', 'components', 'forms', 'dataDisplay', 'navigation', 'overlays', 'patterns'] as const
const foundations = ['typography', 'colors', 'effects', 'icons'] as const
const spacingExamples = [
  ['gap-2', 'rounded-xs'], ['gap-2', 'rounded-sm'], ['gap-2', 'rounded-md'], ['gap-2', 'rounded-lg'],
] as const
const typographyScale = ['text-xs', 'text-sm', 'text-base', 'text-xl', 'font-mono'] as const
type Panel = typeof panels[number]
type Foundation = typeof foundations[number]
type PatternRow = { id: string; title: string; slug: string; summary: string; topic: string; status: 'draft' | 'published' | 'modified' | 'missing' }

const examples = {
  foundations: ['Container', 'Heading', 'Text'],
  components: ['Alert', 'Avatar', 'Badge', 'Button', 'Empty', 'Item', 'Separator', 'IconButton', 'Kbd', 'Skeleton', 'Spinner', 'StatusBadge', 'Tooltip'],
  forms: ['Checkbox', 'Combobox', 'Field', 'Input', 'Label', 'OtpInput', 'RadioGroup', 'Select', 'Switch', 'Textarea'],
  dataDisplay: ['ButtonGroup', 'DataGrid', 'DataTable', 'Table', 'createDataTableColumnHelper', 'useDataTable'],
  navigation: ['Tabs'],
  overlays: ['Command', 'Dialog', 'Drawer', 'DropdownMenu', 'FocusModal', 'Popover', 'useDashboardPrompt'],
  patterns: [],
} satisfies Record<Panel, readonly string[]>

function readPanel(key: string): Panel {
  try {
    const saved = window.localStorage.getItem(key)
    return panels.find(value => value === saved) ?? 'foundations'
  } catch { return 'foundations' }
}

export function UIPlayground({ client, headerPattern, workspaceIdentity }: { client: DashboardClient; headerPattern: ReactNode; workspaceIdentity: string }) {
  const { t } = useTranslation('dashboard')
  const preferenceScope = workspacePreferenceScope(client.recoveryEndpoint, workspaceIdentity)
  const preference = `tbd-ui-playground:${preferenceScope}:panel:v1`
  const [panel, setPanel] = useState<Panel>(() => readPanel(preference))
  const triggers = useRef<Partial<Record<Panel, HTMLElement | null>>>({})
  function selectPanel(value: string) {
    const next = panels.find(item => item === value)
    if (!next) return
    setPanel(next)
    try { window.localStorage.setItem(preference, next) } catch { /* The active tab still works without storage. */ }
  }
  return <Page>
    <PageHeading title={t('navigation.playground')} subtitle={t('developer.uiPlayground.intro')} actions={<Badge>{t('developer.uiPlayground.developerOnly')}</Badge>} />
    <Tabs value={panel} onValueChange={selectPanel} activationMode="manual">
      <Tabs.List aria-label={t('developer.uiPlayground.sections')} className="max-w-full justify-center-safe overflow-x-auto [&>*]:shrink-0">
        {panels.map(item => <Tabs.Trigger ref={node => { triggers.current[item] = node }} key={item} value={item}>{t(`developer.uiPlayground.${item}`)}</Tabs.Trigger>)}
      </Tabs.List>
      <Tabs.Content value="foundations" className="grid min-w-0 gap-6 pt-6">
        <FoundationPanel />
        <ExportInventory onOpen={next => { selectPanel(next); triggers.current[next]?.focus() }} />
      </Tabs.Content>
      <Tabs.Content value="components" className="grid min-w-0 gap-6 pt-6"><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.themePreviewHint')}</Text><PlaygroundControls /><ResourcePrimitives /></Tabs.Content>
      <Tabs.Content value="forms" className="grid min-w-0 gap-6 pt-6"><PlaygroundForms /></Tabs.Content>
      <Tabs.Content value="dataDisplay" className="grid min-w-0 gap-6 pt-6"><CollectionPatterns storageScope={preference} /><DisplayTable /></Tabs.Content>
      <Tabs.Content value="navigation" className="grid min-w-0 gap-6 pt-6"><PlaygroundNavigation /></Tabs.Content>
      <Tabs.Content value="overlays" className="grid min-w-0 gap-6 pt-6"><PlaygroundOverlays /><FocusModalPatterns /></Tabs.Content>
      <Tabs.Content value="patterns" className="grid min-w-0 gap-6 pt-6">
        {headerPattern}
        <DocumentPatterns />
        <EditorialFixturePatterns>{fixture => <LocalizationPattern client={fixture} preferenceScope={preferenceScope} />}</EditorialFixturePatterns>
        <ReorderPattern />
        <Page layout="two-column">
          <Page.Main><Container><Heading level="h2">{t('developer.uiPlayground.primaryPage')}</Heading><Text size="small">{t('developer.uiPlayground.primaryContent')}</Text></Container></Page.Main>
          <Page.Sidebar><Container><Heading level="h2">{t('developer.uiPlayground.secondaryPage')}</Heading><Text size="small">{t('developer.uiPlayground.secondaryContent')}</Text></Container></Page.Sidebar>
        </Page>
      </Tabs.Content>
    </Tabs>
  </Page>
}

function ExportInventory({ onOpen }: { onOpen(panel: Panel): void }) {
  const { t } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const names = [...new Set(Object.values(examples).flat())].sort()
  const matching = names.filter(name => name.toLowerCase().includes(query.trim().toLowerCase()))
  return <Container className="grid min-w-0 gap-4">
    <Heading level="h2">{t('developer.uiPlayground.inventory')}</Heading>
    <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.componentCount', { shown: matching.length, package: 'aonida/ui' })}</Text>
    <SearchInput className="max-w-sm" aria-label={t('developer.uiPlayground.searchExports')} value={query} onChange={event => setQuery(event.target.value)} />
    {matching.length === 0 && <Text size="small" role="status">{t('developer.uiPlayground.noExamples')}</Text>}
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
      {matching.map(name => {
        const panel = panels.find(panel => (examples[panel] as readonly string[]).includes(name))
        const library = name === 'Toaster' || name === 'TooltipProvider'
        return <li key={name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-ui-border-base py-1">
          <code className="wrap-anywhere">{name}</code>
          {panel && !library ? <Button type="button" size="sm" variant="ghost" onClick={() => {
            onOpen(panel)
          }}>{t(`developer.uiPlayground.${panel}`)}</Button> : <Text size="xsmall" className="text-ui-fg-subtle">{t('developer.uiPlayground.providerExport')}</Text>}
        </li>
      })}
    </ul>
  </Container>
}

function FoundationPanel() {
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const [view, setView] = useState<Foundation>('typography')
  const [query, setQuery] = useState('')
  const [icons, setIcons] = useState<Record<string, DashboardActionIcon>>()
  const [iconsError, setIconsError] = useState(false)
  const [shown, setShown] = useState(96)
  const [fonts, setFonts] = useState<{ inter: boolean; mono: boolean }>()
  const fontStatus = fonts ? [
    t('developer.uiPlayground.fontState', { font: 'Inter', weights: '400/500', state: t(fonts.inter ? 'developer.uiPlayground.fontLoaded' : 'developer.uiPlayground.fontMissing') }),
    t('developer.uiPlayground.fontState', { font: 'Roboto Mono', weights: '400/500', state: t(fonts.mono ? 'developer.uiPlayground.fontLoaded' : 'developer.uiPlayground.fontMissing') }),
  ].join(' · ') : t('developer.uiPlayground.fontChecking')

  useEffect(() => {
    if (view !== 'icons' || icons) return
    let alive = true
    void import('aonida/dashboard/assets/content-icons.js').then(module => {
      if (alive) setIcons(module.iconCatalog)
    }).catch(() => { if (alive) setIconsError(true) })
    return () => { alive = false }
  }, [view, icons])
  useEffect(() => {
    if (view !== 'typography') return
    let alive = true
    const faces = ['400 14px "Inter"', '500 14px "Inter"', '400 12px "Roboto Mono"', '500 12px "Roboto Mono"']
    void Promise.all(faces.map(face => document.fonts.load(face))).then(() => {
      if (alive) setFonts({ inter: faces.slice(0, 2).every(face => document.fonts.check(face)), mono: faces.slice(2).every(face => document.fonts.check(face)) })
    }).catch(() => { if (alive) setFonts({ inter: false, mono: false }) })
    return () => { alive = false }
  }, [view])

  const match = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase())
  const filteredIcons = Object.entries(icons ?? {}).filter(([name]) => match(name))
  const colors = dashboardTokens.filter(item => item.token.startsWith('--color-') && match(item.token))
  const shadows = dashboardTokens.filter(item => item.token.startsWith('--shadow-'))
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(message('developer.uiPlayground.copied', { name: value }))
    } catch { toast.error(message('developer.uiPlayground.copyFailed')) }
  }
  return <Container className="grid min-w-0 gap-4">
    <Heading level="h2">{t('developer.uiPlayground.foundations')}</Heading>
    <Tabs value={view} activationMode="manual" onValueChange={value => {
      const next = foundations.find(item => item === value)
      if (next) { setView(next); setQuery(''); setShown(96) }
    }}>
      <Tabs.List aria-label={t('developer.uiPlayground.foundations')} className="max-w-full justify-center-safe overflow-x-auto [&>*]:shrink-0">
        {foundations.map(item => <Tabs.Trigger key={item} value={item}>{t(`developer.uiPlayground.${item}`)}</Tabs.Trigger>)}
      </Tabs.List>
      <Tabs.Content value="typography" className="grid gap-5 pt-4">
        <div className="grid gap-3">
          <Heading level="h2">{t('developer.uiPlayground.headingTwo')}</Heading>
          <Text size="large">{t('developer.uiPlayground.bodySample')}</Text>
          <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.metadataSample')}</Text>
          <code className="w-fit">{t('developer.uiPlayground.technicalTypeSample')}</code>
        </div>
        <Heading level="h3">{t('developer.uiPlayground.typeScale')}</Heading>
        <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.typographyInventory', { count: typographyScale.length, fonts: fontStatus })}</Text>
        <div>{typographyScale.map(token => <TypographyUtilityRow key={token} token={token} />)}</div>
      </Tabs.Content>
      <Tabs.Content value="colors" className="grid gap-4 pt-4">
        <SearchInput className="max-w-sm" aria-label={t('developer.uiPlayground.search', { section: t('developer.uiPlayground.colors') })} value={query} onChange={event => setQuery(event.target.value)} />
        <Text size="small" role="status" className="text-ui-fg-subtle">{t('developer.uiPlayground.colorCount', { count: colors.length })}</Text>
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3">
          {colors.map(({ token, source }) => <li key={token}>
            <Button type="button" variant="secondary" className="h-auto min-h-10 w-full justify-start gap-2 p-2 text-start" onClick={() => void copy(tailwindUtility(token))}>
              <span className="size-6 shrink-0 rounded-sm border border-ui-border-base" style={{ backgroundColor: `var(${source})` }} aria-hidden="true" />
              <span className="min-w-0 wrap-anywhere font-mono text-xs">{tailwindUtility(token)}</span>
            </Button>
          </li>)}
        </ul>
      </Tabs.Content>
      <Tabs.Content value="effects" className="grid gap-6 pt-4">
        <div className="grid gap-3">
          <Heading level="h3">{t('developer.uiPlayground.spacingRadius')}</Heading>
          <div className="flex flex-wrap gap-5">
            {spacingExamples.map(([gap, radius]) => <div key={radius} className="grid gap-2"><div className={`flex ${gap}`}><span className={`size-8 ${radius} border border-ui-border-base bg-ui-bg-subtle`} /><span className={`size-8 ${radius} border border-ui-border-base bg-ui-bg-subtle`} /></div><code>{`${gap} · ${radius}`}</code></div>)}
          </div>
        </div>
        <div className="grid gap-4">
          <Heading level="h3">{t('developer.uiPlayground.elevation')}</Heading>
          <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4">
            {shadows.map(({ token }) => <li key={token} className="grid min-h-20 content-end rounded-md bg-ui-bg-base p-3" style={{ boxShadow: `var(${token})` }}><code className="wrap-anywhere">{token}</code></li>)}
          </ul>
        </div>
      </Tabs.Content>
      <Tabs.Content value="icons" className="grid gap-4 pt-4">
        <SearchInput className="max-w-sm" aria-label={t('developer.uiPlayground.search', { section: t('developer.uiPlayground.icons') })} value={query} onChange={event => { setQuery(event.target.value); setShown(96) }} />
        <Text size="small" role="status" className="text-ui-fg-subtle">{iconsError ? t('developer.uiPlayground.iconLoadFailed') : !icons ? t('developer.uiPlayground.loadingIcons') :
          t('developer.uiPlayground.iconCount', { shown: Math.min(shown, filteredIcons.length), matching: filteredIcons.length, total: Object.keys(icons).length })}</Text>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-2">
          {filteredIcons.slice(0, shown).map(([name, IconView]) => <li key={name}>
            <Button type="button" variant="secondary" className="h-auto min-h-18 w-full flex-col gap-2 p-2" onClick={() => void copy(name)}>
              <Icon icon={IconView} /><span className="w-full wrap-anywhere font-mono text-xs">{name}</span>
            </Button>
          </li>)}
        </ul>
        {shown < filteredIcons.length && <Button type="button" variant="secondary" className="w-fit" onClick={() => setShown(count => count + 96)}>{t('developer.uiPlayground.moreIcons')}</Button>}
      </Tabs.Content>
    </Tabs>
  </Container>
}

function TypographyUtilityRow({ token }: { token: string }) {
  const { t } = useTranslation('dashboard')
  const [computed, setComputed] = useState<string>()
  const sampleRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const sample = sampleRef.current
    if (!sample) return
    const style = getComputedStyle(sample)
    setComputed(`${style.fontSize} · ${style.fontWeight} · ${style.lineHeight} · ${style.letterSpacing}`)
  }, [token])
  return <div className="grid items-baseline gap-1 border-t border-ui-border-base py-2.5 sm:grid-cols-[minmax(210px,260px)_minmax(0,1fr)] sm:gap-4 [&>code]:text-xs [&>code]:text-ui-fg-subtle [&>span]:min-w-0 [&>span]:wrap-anywhere" data-typography-row={token}><code>{token}</code><span ref={sampleRef} className={token} data-typography-token={token}>{t('developer.uiPlayground.fontSpecimen')}</span><small>{computed ?? t('developer.uiPlayground.loadingComputedStyles')}</small></div>
}

function CollectionPatterns({ storageScope }: { storageScope: string }) {
  const { t, i18n } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const [selectedView, setSelectedView] = useState('')
  const [expression, setExpression] = useState<FilterExpression>([])
  const [sorting, setSorting] = useState<ColumnSort | null>({ id: 'title', desc: false })
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [selection, setSelection] = useState<DataTableRowSelectionState>({})
  const [changed, setChanged] = useState<string[]>([])
  const [display, setDisplay] = useState('ready')
  const [addedRows, setAddedRows] = useState(0)
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({})
  const [columnOrder, setColumnOrder] = useState(['title', 'slug', 'status'])
  const reset = () => { setPagination(value => ({ ...value, pageIndex: 0 })); setSelection({}) }
  const normalize = (value: string) => value.trim().toLocaleLowerCase(i18n.language)
  const textFields = [
    { id: 'title', label: t('developer.uiPlayground.titleField') }, { id: 'slug', label: t('developer.uiPlayground.slugField') },
    { id: 'summary', label: t('developer.uiPlayground.collectionSummary') }, { id: 'topic', label: t('developer.uiPlayground.collectionTopic') },
  ] as const
  const campaign: PatternRow = { id: '1', title: t('developer.uiPlayground.summerCampaign'), slug: 'summer-campaign', status: 'published',
    summary: t('developer.uiPlayground.collectionFilterSummary'), topic: t('developer.uiPlayground.collectionFilterTopic') }
  const columns = useMemo(() => {
    const helper = createDataTableColumnHelper<PatternRow>()
    return [
      helper.select(),
      helper.accessor('title', { header: t('developer.uiPlayground.titleField'), enableSorting: true, minSize: 180 }),
      helper.accessor('slug', { header: t('developer.uiPlayground.slugField'), enableSorting: true, minSize: 160 }),
      helper.display({ id: 'status', header: t('developer.uiPlayground.statusLabel'), cell: ({ row }) => <DocumentStatus status={row.original.status} compact /> }),
    ]
  }, [t])
  const displayedRows: PatternRow[] = display === 'empty' ? [] : [
    campaign,
    { id: '2', title: t('developer.uiPlayground.collectionLaunch'), slug: 'collection-launch', status: 'draft', summary: '', topic: '' },
    { id: '3', title: t('developer.uiPlayground.dashboardEditorial'), slug: 'dashboard-editorial', status: 'modified', summary: '', topic: '' },
    ...Array.from({ length: 32 + addedRows }, (_, index): PatternRow => ({
      ...campaign, id: `edition-${index + 1}`, title: `${campaign.title} ${new Intl.NumberFormat(i18n.language).format(index + 1)}`,
      slug: `${campaign.slug}-${index + 1}`,
      status: index >= 32 ? 'draft' : index % 8 === 0 ? 'modified' : 'published',
    })),
  ]
  const groups = filterGroups(expression)
  const matches = (row: PatternRow, condition: FilterCondition) => {
    const actual = condition.field === '$publication' ? row.status : row[condition.field as keyof PatternRow]
    const value = typeof condition.value === 'string' ? condition.value : ''
    switch (condition.operator) {
      case 'contains': return actual.includes(value)
      case 'notContains': return !actual.includes(value)
      case 'eq': return actual === value
      case 'ne': return actual !== value
      case 'startsWith': return actual.startsWith(value)
      case 'endsWith': return actual.endsWith(value)
      case 'isEmpty': return actual === ''
      case 'isNotEmpty': return actual !== ''
      default: return false
    }
  }
  const filtered = displayedRows.map(row => changed.includes(row.id) ? { ...row, status: 'published' as const } : row).filter(row =>
    normalize(row.title).includes(normalize(query)) && (!groups.length || groups.some(group => group.every(condition => matches(row, condition)))))
  const sorted = sorting ? [...filtered].sort((a, b) => {
    const key = sorting.id === 'slug' ? 'slug' : 'title'
    const result = a[key].localeCompare(b[key], i18n.language)
    return sorting.desc ? -result : result
  }) : filtered
  const start = pagination.pageIndex * pagination.pageSize
  const instance = useDataTable<PatternRow>({
    data: sorted.slice(start, start + pagination.pageSize), columns, getRowId: row => row.id, rowCount: sorted.length,
    pagination: { state: pagination, onPaginationChange: next => { setPagination(next); setSelection({}) } },
    search: { state: query, onSearchChange: value => { if (display === 'noResults') setDisplay('ready'); setQuery(value); reset() }, debounce: 0 },
    sorting: { state: sorting, onSortingChange: value => { setSorting(value); reset() } },
    columnVisibility: { state: columnVisibility, onColumnVisibilityChange: setColumnVisibility },
    columnOrder: { state: ['select', ...columnOrder], onColumnOrderChange: value => setColumnOrder(value.filter(id => id !== 'select')) },
    filtering: { state: {}, expression, onFilteringChange: (_values, next) => { setExpression(next); reset() } },
    rowSelection: { state: selection, onRowSelectionChange: setSelection, enableRowSelection: display === 'ready' },
    commands: [{ label: t('publishing.publish'), shortcut: 'p', action: selected => {
      setChanged(previous => [...new Set([...previous, ...Object.keys(selected).filter(id => selected[id])])])
      reset()
    } }],
    filters: [...textFields.map(field => ({ ...field, type: 'string' as const, operators: filterOperators(fixtureViewFields.find(item => item.name === field.id)!), placeholder: t('collections.filters.enterText') })),
      { id: '$publication', type: 'radio', label: t('developer.uiPlayground.statusLabel'), operators: ['eq'], options: [
      { label: t('common.status.draft'), value: 'draft' }, { label: t('common.status.published'), value: 'published' }, { label: t('common.status.modified'), value: 'modified' },
    ] }],
  })
  return <section className="grid min-w-0 gap-3">
    <Heading level="h2">{t('developer.uiPlayground.collectionExample')}</Heading>
    <DataTable instance={instance} className="min-w-0">
      <CollectionLayout heading={<PageHeading title={t('developer.uiPlayground.articles')} subtitle={t('developer.uiPlayground.editorialContent')} titleActions={
        <DropdownMenu>
          <DropdownMenu.Trigger asChild><IconButton type="button" size="small" variant="ghost" aria-label={t('collections.actions.collection')}>
            <Icon icon={dashboardIcons.control.menu} />
          </IconButton></DropdownMenu.Trigger>
          <DropdownMenu.Content align="start">
            <DropdownMenu.Item onSelect={() => {
              setDisplay('ready'); setQuery(''); reset()
              setExpression([{ field: '$publication', operator: 'eq', value: campaign.status },
                ...textFields.map(({ id }) => ({ field: id, operator: 'contains' as const, value: campaign[id] }))])
            }}><Icon icon={dashboardIcons.action.filter} />{t('developer.uiPlayground.showCollectionFilters')}</DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.RadioGroup value={display} onValueChange={value => {
              setDisplay(value)
              setExpression([])
              setQuery(value === 'noResults' ? 'fixture-no-matching-document' : '')
              reset()
            }}>
              {(['ready', 'loading', 'refreshing', 'empty', 'noResults', 'failure'] as const).map(value => <DropdownMenu.RadioItem key={value} value={value}>{t(`developer.uiPlayground.tableState.${value}`)}</DropdownMenu.RadioItem>)}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu>} actions={<Button type="button" size="sm" onClick={() => {
          setDisplay('ready'); setAddedRows(count => count + 1)
        }}><Icon icon={dashboardIcons.action.create} />{t('common.actions.create')}</Button>} />}
        toolbar={<CollectionToolbar views={<SavedViews storageScope={storageScope} modelId="fixture-articles" fields={fixtureViewFields} columns={['title', 'slug', 'status']}
          translationAvailable={false} selected={selectedView}
          value={{ q: query, filterExpression: expression, sort: sorting ? (sorting.desc ? '-' : '') + sorting.id : undefined,
            columnVisibility, columnOrder }}
          onApply={(view, id) => {
            setSelectedView(id ?? ''); setQuery(view.q ?? '')
            const legacy: FilterCondition[] = Object.entries(view.filters ?? {}).map(([field, value]) => ({ field, operator: 'contains', value }))
            if (view.publication) legacy.unshift({ field: '$publication', operator: 'eq', value: view.publication })
            setExpression(prependFilterConditions(legacy, view.filterExpression ?? []))
            setSorting(view.sort ? { id: view.sort.replace(/^-/, ''), desc: view.sort.startsWith('-') } : null)
            if (view.columnVisibility) setColumnVisibility({ ...view.columnVisibility })
            if (view.columnOrder) setColumnOrder([...view.columnOrder])
            reset()
          }} />} searchLabel={t('developer.uiPlayground.searchArticles')} refreshing={display === 'refreshing'} />}>
        {display === 'loading' ? <CollectionSkeleton />
          : display === 'failure' ? <ErrorPanel title={t('collections.unavailable.loadFailed')}
            error={message('errors.offline')} retry={() => setDisplay('ready')} /> : <>
          <DataTable.Table emptyState={{
            empty: { heading: t('developer.uiPlayground.noArticles'), description: t('developer.uiPlayground.noArticlesDescription') },
            filtered: { heading: t('developer.uiPlayground.noMatchingArticles'), description: t('developer.uiPlayground.noMatchingArticlesDescription') },
          }} />
          <DataTable.Pagination translations={{ of: t('collections.table.pagination.of'), results: t('collections.table.pagination.results'), pages: t('collections.table.pagination.pages'), prev: t('collections.table.pagination.previous'), next: t('collections.table.pagination.next') }} />
        </>}
      </CollectionLayout>
      {display === 'ready' && <TableSelectionCommandBar instance={instance} selectedLabel={count => t('collections.selection.selected', { count })} />}
    </DataTable>
  </section>
}

const fixtureViewFields = (['title', 'slug', 'summary', 'topic'] as const).map(name => ({ name, path: name, type: 'text', dataType: 'string' as const, required: false, localized: false }))

function DisplayTable() {
  const { t } = useTranslation('dashboard')
  return <Container className="grid min-w-0 gap-3">
    <Heading level="h2">{t('developer.uiPlayground.summaryTable')}</Heading>
    <div className="overflow-x-auto">
      <Table>
        <TableHeader><TableRow><TableHead>{t('developer.uiPlayground.titleField')}</TableHead><TableHead>{t('developer.uiPlayground.statusLabel')}</TableHead></TableRow></TableHeader>
        <TableBody><TableRow><TableCell>{t('developer.uiPlayground.summerCampaign')}</TableCell><TableCell><DocumentStatus status="published" compact /></TableCell></TableRow></TableBody>
      </Table>
    </div>
  </Container>
}

function ResourcePrimitives() {
  const { t } = useTranslation('dashboard')
  return <Container className="grid min-w-0 gap-4">
    <Heading level="h2">{t('developer.uiPlayground.dataDisplay')}</Heading>
    <div className="grid gap-6 md:grid-cols-2">
      <Empty className="min-h-36 rounded-lg border border-ui-border-base p-6">
        <EmptyHeader>
          <EmptyTitle className="text-base tracking-normal">{t('developer.uiPlayground.noArticles')}</EmptyTitle>
          <EmptyDescription>{t('developer.uiPlayground.noArticlesDescription')}</EmptyDescription>
        </EmptyHeader>
      </Empty>
      <Item variant="outline" size="sm">
        <ItemMedia variant="icon"><Icon icon={dashboardIcons.content.document} /></ItemMedia>
        <ItemContent>
          <ItemTitle>{t('developer.uiPlayground.summerCampaign')}</ItemTitle>
          <ItemDescription>{t('developer.uiPlayground.articles')}</ItemDescription>
        </ItemContent>
      </Item>
    </div>
  </Container>
}

function DocumentPatterns() {
  const { t } = useTranslation('dashboard')
  const [status, setStatus] = useState<'modified' | 'published'>('modified')
  const [scope, setScope] = useState('en')
  const [title, setTitle] = useState<string>()
  const [target, setTarget] = useState('')
  const [focused, setFocused] = useState(false)
  const fieldTrigger = useRef<HTMLButtonElement>(null)
  const titleValue = title ?? t('developer.uiPlayground.summerCampaign')
  const changeTitle = (value: string) => {
    setTitle(value)
    setStatus('modified')
    setTarget('')
  }

  return <Container className="grid min-w-0 gap-4">
    <Heading level="h2">{t('developer.uiPlayground.documentExample')}</Heading>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Heading level="h3" className="wrap-anywhere">{titleValue || t('developer.uiPlayground.titleField')}</Heading>
      <Select size="small" value={scope} onValueChange={setScope}>
        <Select.Trigger aria-label={t('developer.uiPlayground.publicationScope')}><Select.Value /></Select.Trigger>
        <Select.Content>
          <Select.Item value={allLocaleOption}>{t('localization.allLocales')}</Select.Item>
          <Select.Item value="en">{t('developer.uiPlayground.localeEnglish')}</Select.Item>
          <Select.Item value="pl">{t('developer.uiPlayground.localePolish')}</Select.Item>
        </Select.Content>
      </Select>
    </div>
    <DocumentToolbar className="static" status={<DocumentStatus status={status} />}
      primaryAction={<PublicationAction scope={scope} locales={['en', 'pl']} publishing={false} mayPublish
        blockReason={() => !titleValue.trim() ? t('developer.uiPlayground.titleRequired') : status === 'published' ? t('publishing.nothingToPublish') : undefined}
        onPublish={locale => {
          setTarget(locale === allLocaleOption ? t('localization.allLocales') : locale === 'pl' ? t('developer.uiPlayground.localePolish') : t('developer.uiPlayground.localeEnglish'))
          setStatus('published')
        }} />} />
    {target && <Text size="small" role="status">{t('developer.uiPlayground.fixturePublished', { target })}</Text>}
    <div className="grid max-w-2xl gap-5">
      <FieldLayout id="pattern-title" label={t('developer.uiPlayground.titleField')} required description={t('developer.uiPlayground.titleDescription')} actions={
        <FieldActions label={t('developer.uiPlayground.titleField')} triggerRef={fieldTrigger}
          onFocus={() => window.requestAnimationFrame(() => setFocused(true))}
          onUseDefault={() => changeTitle(t('developer.uiPlayground.summerCampaign'))} />}>
        <Input id="pattern-title" value={titleValue} aria-required="true" aria-describedby="pattern-title-description" onChange={event => changeTitle(event.target.value)} />
      </FieldLayout>
      <FieldLayout id="pattern-invalid" label={t('developer.uiPlayground.slugField')} required description={t('developer.uiPlayground.slugDescription')} error={t('developer.uiPlayground.slugInUse')}>
        <Input id="pattern-invalid" defaultValue="summer-campaign" aria-required="true" aria-invalid="true" aria-describedby="pattern-invalid-description pattern-invalid-error" />
      </FieldLayout>
      <FieldLayout id="pattern-featured" label={t('developer.uiPlayground.featuredFlag')} inlineControl shared>
        <Switch id="pattern-featured" aria-labelledby="pattern-featured-label" defaultChecked />
      </FieldLayout>
      <FieldLayout id="pattern-readonly" label={t('developer.uiPlayground.publishedTitle')}>
        <Input id="pattern-readonly" value={t('developer.uiPlayground.summerCampaign')} readOnly />
      </FieldLayout>
    </div>
    {focused && <FieldFocusModal label={t('developer.uiPlayground.titleField')} readOnly={false} canClose={() => true}
      onClose={() => setFocused(false)} restoreFocus={() => fieldTrigger.current?.focus({ preventScroll: true })}>
      <FieldLayout id="pattern-focused-title" label={t('developer.uiPlayground.titleField')} required>
        <Input id="pattern-focused-title" value={titleValue} onChange={event => changeTitle(event.target.value)} />
      </FieldLayout>
    </FieldFocusModal>}
  </Container>
}

function ReorderPattern() {
  const { t } = useTranslation('dashboard')
  const [order, setOrder] = useState(['title', 'summary', 'category'])
  const [commits, setCommits] = useState(0)
  const labels = new Map([['title', t('developer.uiPlayground.titleField')], ['summary', t('developer.uiPlayground.summaryField')], ['category', t('developer.uiPlayground.categoryField')]])
  return <Container className="grid gap-4">
    <Heading level="h2">{t('developer.uiPlayground.reorderExample')}</Heading>
    <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.reorderHint')}</Text>
    <ReorderableList label={t('developer.uiPlayground.reorderExample')} items={order.map(id => ({ id, label: labels.get(id)! }))} onReorder={next => { setOrder(next); setCommits(value => value + 1) }}
      renderItem={(id, index, handle) => <div className="flex min-w-0 items-center gap-3 rounded-md border border-ui-border-base px-3 py-2">
        {handle}<Text size="small">{labels.get(id)}</Text><Badge className="ms-auto" size="2xsmall">{index + 1}</Badge>
      </div>} />
    <output data-reorder-commits={commits} className="sr-only">{order.join(',')}</output>
    <VirtualSelectionExample />
  </Container>
}

function VirtualSelectionExample() {
  const { t } = useTranslation('dashboard')
  const rows = useMemo(() => Array.from({ length: 100 }, (_, index) => ({ id: String(index + 1) })), [])
  const [chosen, choose] = useState(['1', '3'])
  const [expanded, expand] = useState(false)
  const [assigned, assign] = useState<string[]>([])
  const [disallowed, setDisallowed] = useState(false)
  const [failing, setFailing] = useState(false)
  const add = () => assign(previous => [...new Set([...previous, ...chosen])])
  const folder = t('drop.folder')
  return <div className="grid gap-3 sm:grid-cols-2">
    <div>
      <DropHandle source={{ items: chosen.map(id => ({ kind: 'example-record', id })), label: t('drop.selected'),
        intents: ['assign'], commit: () => { if (failing) throw new Error('Example drop failed.'); add() } }} />
      <VirtualList items={rows} label={t('drop.selected')} height={150} estimateSize={36}>{row =>
        <label className="flex h-9 items-center gap-2"><input type="checkbox" checked={chosen.includes(row.id)}
          onChange={() => choose(chosen.includes(row.id) ? chosen.filter(id => id !== row.id) : [...chosen, row.id])} />
          {t('drop.record', { id:row.id })}</label>}
      </VirtualList>
    </div>
    <aside className="max-h-40 overflow-auto">
      <DropZone target={{ identity: { kind: 'example-folder', id: 'later' }, intent: 'assign',
        label: folder, expand: () => expand(true), accepts: request =>
          !disallowed && request.items.every(item => item.kind === 'example-record' && chosen.includes(item.id)) || t('drop.denied') }}>
        <Button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>{folder} ({assigned.length})</Button>
        <Button type="button" onClick={() => setDisallowed(value => !value)}>{disallowed ? 'Allow drop' : 'Reject drop'}</Button>
        <Button type="button" onClick={() => setFailing(value => !value)}>{failing ? 'Allow commit' : 'Fail commit'}</Button>
        {expanded && <div className="ms-4">
          <Button type="button" disabled={!chosen.length} onClick={add}>{t('drop.add')}</Button>
          <ul>{assigned.map(id => <li key={id}>{t('drop.record', { id })}</li>)}</ul>
        </div>}
      </DropZone>
    </aside>
  </div>
}

type FocusModalExample = 'form' | 'wide' | 'read-only' | 'nested'

function FocusModalPatterns() {
  const { t } = useTranslation('dashboard')
  const [example, setExample] = useState<FocusModalExample | null>(null)
  const [nestedOpen, setNestedOpen] = useState(false)
  const [name, setName] = useState('')
  const [invalidName, setInvalidName] = useState(false)
  const [savedName, setSavedName] = useState('')
  const [poster, setPoster] = useState('still-life')
  const [selectedPoster, setSelectedPoster] = useState(poster)
  const opener = useRef<HTMLButtonElement | null>(null)
  const nestedOpener = useRef<HTMLButtonElement>(null)
  const openExample = (value: FocusModalExample, trigger: HTMLButtonElement) => {
    opener.current = trigger
    setInvalidName(false)
    setExample(value)
  }
  const restoreFocus = (event: Event) => {
    if (!opener.current?.isConnected) return
    event.preventDefault()
    opener.current.focus({ preventScroll: true })
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) {
      setInvalidName(true)
      return
    }
    setInvalidName(false)
    setSavedName(name.trim())
    setExample(null)
  }

  return <Container className="grid min-w-0 gap-4">
    <Heading level="h2">{t('developer.uiPlayground.modalExample')}</Heading>
    <Text size="small">{t('developer.uiPlayground.modalDescription')}</Text>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" onClick={event => openExample('form', event.currentTarget)}>{t('developer.uiPlayground.ordinaryModal')}</Button>
      <Button type="button" variant="secondary" onClick={event => openExample('wide', event.currentTarget)}>{t('developer.uiPlayground.wideModal')}</Button>
      <Button type="button" variant="secondary" onClick={event => openExample('read-only', event.currentTarget)}>{t('developer.uiPlayground.readonlyModal')}</Button>
      <Button type="button" variant="secondary" onClick={event => openExample('nested', event.currentTarget)}>{t('developer.uiPlayground.nestedModal')}</Button>
    </div>
    {savedName && <Text role="status" size="small">{t('developer.uiPlayground.exampleSaved', { name: savedName })}</Text>}
    {example === 'form' && <FocusModal open onOpenChange={open => { if (!open) setExample(null) }}>
      <FocusModal.Content onCloseAutoFocus={restoreFocus} aria-describedby="pattern-key-description">
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('developer.uiPlayground.createKey')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0">
          <div className="mx-auto grid w-full max-w-lg gap-5 px-4 py-6 sm:px-6 sm:py-8">
            <Text as="p" id="pattern-key-description" size="small">{t('developer.uiPlayground.keyDescription')}</Text>
            <form className="grid gap-4" id="pattern-key-form" onSubmit={submit}>
              <FieldLayout id="pattern-key-name" label={t('developer.uiPlayground.keyName')} required description={t('developer.uiPlayground.keyNameDescription')} error={invalidName ? t('developer.uiPlayground.apiKeyNameRequired') : undefined}>
                <Input id="pattern-key-name" value={name} onChange={event => setName(event.target.value)} aria-invalid={invalidName} />
              </FieldLayout>
            </form>
          </div>
        </FocusModal.Body>
        <FocusModal.Footer>
          <FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.cancel')}</Button></FocusModal.Close>
          <Button type="submit" form="pattern-key-form"><Icon icon={dashboardIcons.action.save} />{t('common.actions.saveChanges')}</Button>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>}
    {example === 'wide' && <FocusModal open onOpenChange={open => { if (!open) setExample(null) }}>
      <FocusModal.Content onCloseAutoFocus={restoreFocus} aria-describedby="pattern-wide-description">
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('developer.uiPlayground.revisionExample')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0">
          <div className="grid gap-3 p-4 sm:p-6">
            <Text as="p" id="pattern-wide-description" size="small">{t('developer.uiPlayground.wideDescription')}</Text>
            {Array.from({ length: 18 }, (_, index) => <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-ui-border-base px-3 py-2.5 max-sm:[&>:nth-child(2)]:col-span-full max-sm:[&>:nth-child(2)]:row-start-2 sm:grid-cols-[minmax(100px,1fr)_minmax(160px,2fr)_auto] sm:gap-4" key={index}><Text size="small">{t('developer.uiPlayground.numberedField', { number: index + 1 })}</Text><Text size="small">{t('developer.uiPlayground.comparisonValue')}</Text><Badge color={index % 2 ? 'grey' : 'green'}>{index % 2 ? t('developer.uiPlayground.unchanged') : t('developer.uiPlayground.changed')}</Badge></div>)}
          </div>
        </FocusModal.Body>
        <FocusModal.Footer>
          <FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.cancel')}</Button></FocusModal.Close>
          <Button type="button" onClick={() => setExample(null)}><Icon icon={dashboardIcons.control.selected} />{t('common.actions.apply')}</Button>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>}
    {example === 'read-only' && <FocusModal open onOpenChange={open => { if (!open) setExample(null) }}>
      <FocusModal.Content onCloseAutoFocus={restoreFocus} aria-describedby="pattern-readonly-description">
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('developer.uiPlayground.readonlyDocument')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0">
          <div className="mx-auto grid w-full max-w-lg gap-5 px-4 py-6 sm:px-6 sm:py-8">
            <Text as="p" id="pattern-readonly-description" size="small">{t('developer.uiPlayground.readOnlyDescription')}</Text>
            <FieldLayout id="pattern-published-title" label={t('developer.uiPlayground.titleField')}><Input id="pattern-published-title" value={t('developer.uiPlayground.summerCampaign')} disabled /></FieldLayout>
          </div>
        </FocusModal.Body>
        <FocusModal.Footer>
          <FocusModal.Close asChild><Button type="button" variant="secondary"><Icon icon={dashboardIcons.control.close} />{t('common.actions.close')}</Button></FocusModal.Close>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>}
    {example === 'nested' && <FocusModal open onOpenChange={open => { if (!open) { setNestedOpen(false); setExample(null) } }}>
      <FocusModal.Content onCloseAutoFocus={restoreFocus}>
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('developer.uiPlayground.videoExample')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0">
          <div className="mx-auto grid w-full max-w-lg gap-5 px-4 py-6 sm:px-6 sm:py-8"><FocusModal.Description className="text-sm">{t('developer.uiPlayground.nestedDescription')}</FocusModal.Description><Text size="small">{t(poster === 'still-life' ? 'developer.uiPlayground.fixtures.fixtureImage' : 'developer.uiPlayground.fixtures.fixtureImageTwo')}</Text><Button type="button" variant="secondary" ref={nestedOpener} onClick={() => { setSelectedPoster(poster); setNestedOpen(true) }}>{t('developer.uiPlayground.choosePoster')}</Button></div>
        </FocusModal.Body>
        <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.cancel')}</Button></FocusModal.Close><Button type="button" onClick={() => { setSavedName(t('developer.uiPlayground.videoExample')); setExample(null) }}><Icon icon={dashboardIcons.action.save} />{t('common.actions.saveChanges')}</Button></FocusModal.Footer>
      </FocusModal.Content>
      {nestedOpen && <FocusModal open onOpenChange={open => { if (!open) setNestedOpen(false) }}>
        <FocusModal.Content aria-describedby="pattern-nested-description" onCloseAutoFocus={event => {
          if (!nestedOpener.current?.isConnected) return
          event.preventDefault()
          nestedOpener.current.focus({ preventScroll: true })
        }}>
          <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('developer.uiPlayground.selectPoster')}</Heading></FocusModal.Title></FocusModal.Header>
          <FocusModal.Body className="min-h-0"><div className="mx-auto grid w-full max-w-lg gap-5 px-4 py-6 sm:px-6 sm:py-8"><Text as="p" id="pattern-nested-description" size="small">{t('developer.uiPlayground.posterDescription')}</Text>
            <RadioGroup value={selectedPoster} onValueChange={setSelectedPoster} aria-label={t('developer.uiPlayground.selectPoster')}>
              <div className="flex items-center gap-2"><RadioGroup.Item id="fixture-poster-one" value="still-life" /><Label htmlFor="fixture-poster-one">{t('developer.uiPlayground.fixtures.fixtureImage')}</Label></div>
              <div className="flex items-center gap-2"><RadioGroup.Item id="fixture-poster-two" value="botanical" /><Label htmlFor="fixture-poster-two">{t('developer.uiPlayground.fixtures.fixtureImageTwo')}</Label></div>
            </RadioGroup>
          </div></FocusModal.Body>
          <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.cancel')}</Button></FocusModal.Close><Button type="button" onClick={() => { setPoster(selectedPoster); setNestedOpen(false) }}>{t('developer.uiPlayground.select')}</Button></FocusModal.Footer>
        </FocusModal.Content>
      </FocusModal>}
    </FocusModal>}
  </Container>
}

function tailwindUtility(token: string): string {
  if (!token.startsWith('--color-')) return token.slice(2)
  const name = token.slice('--color-'.length)
  if (name.endsWith('-text') || name.endsWith('-icon') || name.startsWith('ui-fg-')) return `text-${name}`
  if (name.endsWith('-border')) return `border-${name}`
  return `bg-${name}`
}


const localizationPatternModel: DashboardModel = {
  id: 'story-pattern', label: 'story-pattern', localization: 'field', singleton: false, publishing: true,
  fields: [
    { name: 'title', path: 'title', type: 'text', dataType: 'string', required: true, localized: true },
    { name: 'summary', path: 'summary', type: 'textarea', dataType: 'string', required: false, localized: true },
    { name: 'category', path: 'category', type: 'text', dataType: 'string', required: false, localized: false },
  ],
}

function LocalizationPattern({ client, preferenceScope }: { client: DashboardClient; preferenceScope: string | undefined }) {
  const { t } = useTranslation('dashboard')
  const [all, setAll] = useState(true)
  const [published, setPublished] = useState(false)
  const variants: LocalizationWorkspace['locales'] = [
    { locale: 'pl', values: { title: 'Letnia kolekcja', summary: 'Nowe rzeczy na lato.' }, status: 'published', published: true, required: 1, complete: 1, started: true, issues: [] },
    { locale: 'en', values: published ? null : { title: 'Summer collection' }, status: published ? 'missing' : 'draft', published: false, required: 1, complete: published ? 0 : 1, started: !published, issues: [],
      ...(!published ? { reviews: { title: { status: 'review-needed', baseline: 'a'.repeat(64) } } } : {}) },
    { locale: 'de', values: null, status: 'missing', published: false, required: 1, complete: 0, started: false, issues: [] },
  ]
  const workspace: LocalizationWorkspace = { id: 'pattern', shared: { category: 'Campaigns' }, locales: variants, hasSharedChanges: false,
    ...(!published ? { sourceLocale: 'pl' } : {}) }
  return <Container>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <Heading level="h2">{t('developer.uiPlayground.localizationExample')}</Heading>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => setAll(value => !value)}>{all ? t('developer.uiPlayground.showSingleLocale') : t('developer.uiPlayground.showAllLocales')}</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setPublished(value => !value)}>{published ? t('developer.uiPlayground.showAllContent') : t('developer.uiPlayground.showPublished')}</Button>
      </div>
    </div>
    <LocalizationPatternForm key={String(published)} client={client} workspace={workspace} singleLocale={all ? undefined : 'pl'} readOnly={published} preferenceScope={preferenceScope} />
  </Container>
}

function LocalizationPatternForm({ client, workspace, singleLocale, readOnly, preferenceScope }: {
  client: DashboardClient; workspace: LocalizationWorkspace; singleLocale: string | undefined; readOnly: boolean; preferenceScope: string | undefined
}) {
  const { t } = useTranslation('dashboard')
  const model = useMemo(() => ({
    ...localizationPatternModel,
    label: t('developer.uiPlayground.storyModel'),
    fields: localizationPatternModel.fields.map(field => ({
      ...field,
      label: field.name === 'title' ? t('developer.uiPlayground.titleField')
        : field.name === 'summary' ? t('developer.uiPlayground.summaryField') : t('developer.uiPlayground.categoryField'),
    })),
  }), [t])
  const form = useForm<Record<string, unknown>>({ defaultValues: {
    shared: workspace.shared ?? {},
    translations: Object.fromEntries(workspace.locales.map((item, index) => [`l${index}`, item.values ?? {}])),
  } })
  const [activeTab, setActiveTab] = useState(model.admin?.tabs?.[0]?.id ?? '__general')
  return <FormProvider {...form}>
    <DocumentToolbar className="static" tools={<TranslationsModal model={model} client={client} readOnly={readOnly} workspace={workspace} preferenceScope={preferenceScope} />} />
    <LocalizationFields workspace={workspace} model={model} client={client} singleLocale={singleLocale} readOnly={readOnly}
      activeTab={activeTab} onTabChange={setActiveTab} />
  </FormProvider>
}
