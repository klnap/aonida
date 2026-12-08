import { useContext, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { icons as dashboardIcons } from '../../components/icons.js'
import { StatusBadge } from '../../components/status-badge.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Popover } from "../../components/ui/popover.js"
import { Tabs } from "../../components/ui/tabs.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { Command, CommandInput, CommandItem, CommandList } from '../../components/ui/command.js'
import { Empty, EmptyHeader, EmptyTitle } from '../../components/ui/empty.js'
import { Page } from '../../layouts/page.js'
import { DocumentStatus, PageHeading } from '../content/editorial-components.js'
import { InlineError } from '../../components/dashboard-states.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { bootstrapKey, editorialFeedKey, useDashboardClient } from '../../core/api/dashboard-queries.js'
import type { SearchState } from '../../core/api/dashboard-queries.js'
import type { WorkspaceNavigationEntry, WorkspacePreferenceEntry } from '../../core/workspace/dashboard-productivity.js'
import type { DashboardBootstrap, DashboardModel } from '@aonida/backend/dashboard-contract'
import { dashboardDestinationKey } from '../../core/navigation/dashboard-navigation.js'
import { isUnavailableResource, workspaceAccess } from '../../core/workspace/workspace-access.js'
import { allLocaleOption, resolveLocaleScope } from '../../core/workspace/locale-scope.js'
import { activeRecoveryScopes, recoveryScope } from '../content/draft-recovery.js'
import { MediaUploadAction } from '../media/media-upload-queue.js'
import { confirmSavedViewCriteria, legacySavedViewKey, prepareSavedView, readSavedViews } from '../content/saved-views.js'
import type { SavedView } from '../content/saved-views.js'
import { message } from '../../i18n/errors.js'
import { dashboardModelIcon, DashboardModelIconsContext } from '../../core/extensions/dashboard-actions.js'
import { LocaleLabel } from '../../components/locale-label.js'
import { ReorderableList } from '../../components/reorderable.js'
import { formatDate } from '../../components/dashboard-format.js'
import { editorialTabs } from '../../core/workspace/workspace-preferences.js'
import type { EditorialTab } from '../../core/workspace/workspace-preferences.js'
import type { EditorialFeedEntry, EditorialFeedMode } from '@aonida/backend/browser'
import { resolveLayout, toLayoutPreference, validateLayoutDefinition } from '../../core/layout/resolve-layout.js'
import type { LayoutDefinition, LayoutEntry, LayoutPreference } from '../../core/layout/types.js'
import type { DashboardHomeWidget } from '../../core/extensions/dashboard-actions.js'
import { DashboardExtensionsContext } from '../../core/extensions/dashboard-actions.js'

const homeLayout: LayoutDefinition = {
  id: 'dashboard.home',
  zones: [{ id: 'main' }, { id: 'sidebar' }],
  entries: [
    { id: 'continue-working', zone: 'main', required: true },
    { id: 'favorites', zone: 'sidebar', allowedZones: ['main', 'sidebar'], hideable: true },
    { id: 'saved-views', zone: 'sidebar', allowedZones: ['main', 'sidebar'], hideable: true },
  ],
}

type PreferenceStatus = 'loading' | 'ready' | 'unavailable'
export interface HomePreferences {
  favorites: readonly WorkspacePreferenceEntry[]
  recents: readonly WorkspacePreferenceEntry[]
  favoriteStatus: PreferenceStatus
  recentStatus: PreferenceStatus
  editorialTab: EditorialTab | undefined
  setEditorialTab(tab: EditorialTab): void
}

type OpenEditorialEntry = (entry: EditorialFeedEntry, singleton: boolean, mode: EditorialFeedMode) => void

export function EditorialHome({ bootstrap, preferences, destinations, stage, locale, onCreate, onSavedView, onEditorialEntry }: {
  bootstrap: DashboardBootstrap
  preferences: HomePreferences
  destinations: ReadonlyMap<string, WorkspaceNavigationEntry>
  stage: 'draft' | 'published'
  locale?: string | undefined
  onCreate(model: string): void
  onSavedView(model: string, search: SearchState): void
  onEditorialEntry: OpenEditorialEntry
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const extensions = useContext(DashboardExtensionsContext)
  const widgets = extensions.flatMap(extension => (extension.homeWidgets ?? []).map(widget => ({ extension: extension.id, ...widget })))
  const models = useMemo(() => workspaceAccess(bootstrap.models, stage).models, [bootstrap.models, stage])
  const collections = models.filter(model => !model.singleton)
  const writable = stage === 'draft' && bootstrap.mutationsAllowed === true
  return <Page>
    <PageHeading title={t('navigation.dashboard')} actions={<>
      <MediaUploadAction client={client} models={collections.filter(model => model.upload)} enabled={writable}
        label={t('navigation.home.upload')} variant="secondary" />
      {writable && <CreatePicker models={collections.filter(model => !model.upload)} destinations={destinations} onSelect={onCreate} />}
    </>} />
    {writable && bootstrap.recoveryIdentity && <RecoveryNotice bootstrap={bootstrap} recents={preferences.recents} locale={locale}
      actor={bootstrap.recoveryIdentity} />}
    <HomeLayout bootstrap={bootstrap} stage={stage} locale={locale} preferences={preferences} destinations={destinations}
      widgets={widgets} models={models} onSavedView={onSavedView} onEditorialEntry={onEditorialEntry} />
  </Page>
}

function HomeLayout({ bootstrap, stage, locale, preferences, destinations, widgets, models, onSavedView, onEditorialEntry }: {
  bootstrap: DashboardBootstrap; stage: 'draft' | 'published'; locale?: string | undefined; preferences: HomePreferences
  destinations: ReadonlyMap<string, WorkspaceNavigationEntry>; widgets: readonly (DashboardHomeWidget & { extension: string })[]; models: readonly DashboardModel[]
  onSavedView(model: string, search: SearchState): void; onEditorialEntry: OpenEditorialEntry
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const confirm = useDashboardPrompt()
  const scopeIdentity = bootstrap.workspaceIdentity
  const layoutQueryKey = ['dashboard', 'layouts', client.recoveryEndpoint, scopeIdentity, bootstrap.authentication?.account?.email, homeLayout.id]
  const layouts = useQuery({
    queryKey: layoutQueryKey,
    queryFn: ({ signal }) => client.getLayouts(homeLayout.id, signal),
    enabled: bootstrap.authentication?.status === 'authenticated' && Boolean(scopeIdentity),
  })
  const [draft, setDraft] = useState<{ preference: LayoutPreference; projectRevision: number | null }>()
  const [layoutAction, setLayoutAction] = useState<'savePersonal' | 'saveProject' | 'resetPersonal' | 'resetProject'>()
  const saving = layoutAction !== undefined
  const savingLayout = useRef(false)
  const [error, setError] = useState<unknown>()
  const definition: LayoutDefinition = {
    ...homeLayout,
    entries: [...homeLayout.entries, ...widgets.map(widget => ({
      id: `extension.${widget.extension}.${widget.id}`,
      zone: 'sidebar',
      allowedZones: ['main', 'sidebar'],
      required: widget.required === true,
      hideable: widget.required !== true,
    }))],
  }
  validateLayoutDefinition(definition)
  const state = layouts.data?.layouts
  const resolved = resolveLayout(definition, {
    personal: draft?.preference ?? state?.personal?.preference,
    project: state?.project?.preference,
  })
  const canEdit = Boolean(scopeIdentity) && layouts.isSuccess
  const label = (entry: LayoutEntry) => {
    if (entry.id === 'continue-working') return t('navigation.home.continueWorking')
    if (entry.id === 'favorites') return t('productivity.favorites')
    if (entry.id === 'saved-views') return t('navigation.home.savedViews')
    const widget = widgets.find(item => `extension.${item.extension}.${item.id}` === entry.id)
    return widget ? t(widget.label) : entry.id
  }

  async function persist(action: NonNullable<typeof layoutAction>, operation: () => Promise<unknown>) {
    if (savingLayout.current) return
    savingLayout.current = true
    setLayoutAction(action)
    setError(undefined)
    try {
      await operation()
      setDraft(undefined)
    } catch (reason) { setError(reason) }
    finally {
      try { await queryClient.invalidateQueries({ queryKey: layoutQueryKey }) }
      finally {
        savingLayout.current = false
        setLayoutAction(undefined)
      }
    }
  }

  function changeEntry(entry: LayoutEntry) {
    if (!draft) return
    const zone = Object.keys(resolved.zones).find(id => resolved.zones[id]?.some(item => item.id === entry.id)) ?? entry.zone
    const entries = [...(resolved.zones[zone] ?? [])]
    const hidden = [...resolved.hidden]
    const index = entries.findIndex(item => item.id === entry.id)
    if (!entry.hideable || entry.required) return
    if (index >= 0) { entries.splice(index, 1); hidden.push(entry) }
    else {
      const hiddenIndex = hidden.findIndex(item => item.id === entry.id)
      if (hiddenIndex < 0) return
      hidden.splice(hiddenIndex, 1)
      entries.push(entry)
    }
    setDraft({ ...draft, preference: toLayoutPreference({ zones: { ...resolved.zones, [zone]: entries }, hidden }) })
  }

  function reorderZone(zone: string, ids: string[]) {
    if (!draft) return
    const entries = new Map([...Object.values(resolved.zones).flat(), ...resolved.hidden].map(entry => [entry.id, entry]))
    const ordered = ids.flatMap(id => {
      const entry = entries.get(id)
      return entry && (entry.allowedZones ?? [entry.zone]).includes(zone) ? [entry] : []
    })
    if (ordered.length !== ids.length) return
    setDraft({ ...draft, preference: toLayoutPreference({
      zones: { ...resolved.zones, [zone]: ordered }, hidden: resolved.hidden,
    }) })
  }

  function moveEntry(entry: LayoutEntry, zone: string) {
    if (!draft || entry.required || !(entry.allowedZones ?? [entry.zone]).includes(zone)) return
    const zones = Object.fromEntries(Object.entries(resolved.zones).map(([id, entries]) => [
      id, id === zone ? [...entries.filter(item => item.id !== entry.id), entry] : entries.filter(item => item.id !== entry.id),
    ]))
    setDraft({ ...draft, preference: toLayoutPreference({ zones, hidden: resolved.hidden }) })
  }

  function moveEntryWithinZone(entry: LayoutEntry, direction: 'up' | 'down') {
    if (!draft) return
    const zone = Object.keys(resolved.zones).find(id => resolved.zones[id]?.some(item => item.id === entry.id))
    if (!zone) return
    const entries = [...resolved.zones[zone]!]
    const index = entries.findIndex(item => item.id === entry.id)
    const next = index + (direction === 'up' ? -1 : 1)
    if (next < 0 || next >= entries.length) return
    entries.splice(index, 1)
    entries.splice(next, 0, entry)
    setDraft({ ...draft, preference: toLayoutPreference({
      zones: { ...resolved.zones, [zone]: entries }, hidden: resolved.hidden,
    }) })
  }

  async function updateProject(edit: NonNullable<typeof draft>, reset = false) {
    if (!await confirm(t => ({
      title: t(reset ? 'navigation.home.resetProject' : 'navigation.home.saveProject'),
      description: t(reset ? 'navigation.home.resetProjectDescription' : 'navigation.home.saveProjectDescription'),
      confirmText: t(reset ? 'navigation.home.resetProject' : 'navigation.home.saveProject'),
      cancelText: t('common.actions.cancel'),
    }))) return
    const revision = edit.projectRevision
    if (reset) {
      if (revision !== null) await persist('resetProject', () => client.resetProjectLayout(homeLayout.id, revision))
    } else await persist('saveProject', () => client.saveProjectLayout(homeLayout.id, edit.preference, revision))
  }

  const render = (entry: LayoutEntry) => {
    if (entry.id === 'continue-working') return <ContinueWorking bootstrap={bootstrap} preferences={preferences} stage={stage} locale={locale} onOpen={onEditorialEntry} />
    if (entry.id === 'favorites') return <Container className="min-w-0 p-0"><Heading level="h2" className="px-4 py-3">{t('productivity.favorites')}</Heading>
      <PreferenceRows entries={preferences.favorites} status={preferences.favoriteStatus} empty={t('productivity.noFavorites')} emptyDescription={t('navigation.home.favoritesHelp')} scrollClass="max-h-72" /></Container>
    if (entry.id === 'saved-views') return bootstrap.recoveryIdentity ? <HomeSavedViews models={models} destinations={destinations} stage={stage} actor={bootstrap.recoveryIdentity} onOpen={onSavedView} /> : null
    const widget = widgets.find(item => `extension.${item.extension}.${item.id}` === entry.id)
    if (!widget) return null
    const Widget = widget.component
    return <Widget stage={stage} locale={locale} />
  }
  const zoneLabel = (zone: string) => t(`navigation.home.zones.${zone}`)
  return <div className="grid min-w-0 gap-3">
    {!draft && <div className="flex justify-end">
      <Button type="button" size="sm" variant="secondary" disabled={!canEdit} onClick={() => {
        setError(undefined)
        setDraft({ preference: toLayoutPreference(resolved), projectRevision: state?.project?.revision ?? null })
      }}><dashboardIcons.action.configure aria-hidden />{t('navigation.home.customizeLayout')}</Button>
    </div>}
    {layouts.isError && <InlineError error={message('navigation.home.layoutUnavailable')} retry={() => void layouts.refetch()} />}
    {error !== undefined && <InlineError error={error} />}
    {draft && <Container className="grid gap-3 p-4">
      <Heading level="h2">{t('navigation.home.customizeLayout')}</Heading>
      {(['main', 'sidebar'] as const).map(zone => <section key={zone} className="grid gap-2">
        <Heading level="h3">{zoneLabel(zone)}</Heading>
        <ReorderableList label={t('navigation.home.reorderZone', { zone: zoneLabel(zone) })}
          items={(resolved.zones[zone] ?? []).map(entry => ({ id: entry.id, label: label(entry) }))}
          showHandles={!saving} onReorder={ids => reorderZone(zone, ids)}
          renderItem={(id, _index, handle) => {
            const entry = resolved.zones[zone]?.find(item => item.id === id)
            if (!entry) return null
            const index = resolved.zones[zone]?.findIndex(item => item.id === id) ?? -1
            const name = label(entry)
            const targets = (entry.allowedZones ?? [entry.zone]).filter(target => target !== zone)
            return <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-2">
              <div className="flex min-w-0 items-center gap-2">{handle}
                <Text className="truncate">{name}</Text></div>
              <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="secondary" disabled={saving || index === 0}
                  onClick={() => moveEntryWithinZone(entry, 'up')} aria-label={t('navigation.home.moveUp', { name })}><dashboardIcons.control.moveUp aria-hidden /></Button>
                <Button size="sm" variant="secondary" disabled={saving || index === (resolved.zones[zone]?.length ?? 0) - 1}
                  onClick={() => moveEntryWithinZone(entry, 'down')} aria-label={t('navigation.home.moveDown', { name })}><dashboardIcons.control.moveDown aria-hidden /></Button>
                {targets.map(target => <Button key={target} size="sm" variant="secondary" disabled={saving}
                  onClick={() => moveEntry(entry, target)} aria-label={t('navigation.home.moveToZone', { name, zone: zoneLabel(target) })}>
                  <dashboardIcons.action.move aria-hidden />{t('navigation.home.moveToZoneShort', { zone: zoneLabel(target) })}</Button>)}
                <Button size="sm" variant="secondary" disabled={saving || !entry.hideable || entry.required}
                  onClick={() => changeEntry(entry)} aria-label={t('navigation.home.hideWidgetName', { name })}>
                  {t('navigation.home.hideWidget')}
                </Button>
              </div>
            </div>
          }} />
      </section>)}
      {resolved.hidden.length > 0 && <section className="grid gap-2">
        <Heading level="h3">{t('navigation.home.zones.hidden')}</Heading>
        <ul className="grid gap-2">{resolved.hidden.map(entry => {
          const name = label(entry)
          return <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
            <Text>{name}</Text>
            <Button size="sm" variant="secondary" disabled={saving || !entry.hideable || entry.required}
              onClick={() => changeEntry(entry)} aria-label={t('navigation.home.showWidgetName', { name })}>
              {t('navigation.home.showWidget')}
            </Button>
          </li>
        })}</ul>
      </section>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" loading={layoutAction === 'savePersonal'} disabled={!canEdit || saving}
          onClick={() => void persist('savePersonal', () => client.savePersonalLayout(homeLayout.id, draft.preference))}>
          <dashboardIcons.action.save aria-hidden />{t('navigation.home.savePersonal')}
        </Button>
        <Button size="sm" variant="secondary" loading={layoutAction === 'saveProject'} disabled={!canEdit || saving}
          onClick={() => void updateProject(draft)}><dashboardIcons.action.save aria-hidden />{t('navigation.home.saveProject')}</Button>
        {state?.personal && <Button size="sm" variant="ghost" loading={layoutAction === 'resetPersonal'} disabled={!canEdit || saving}
          onClick={() => void persist('resetPersonal', () => client.resetPersonalLayout(homeLayout.id))}><dashboardIcons.action.restore aria-hidden />{t('navigation.home.resetPersonal')}</Button>}
        {state?.project && <Button size="sm" variant="ghost" loading={layoutAction === 'resetProject'} disabled={!canEdit || saving}
          onClick={() => void updateProject(draft, true)}><dashboardIcons.action.restore aria-hidden />{t('navigation.home.resetProject')}</Button>}
        <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setError(undefined); setDraft(undefined) }}>{t('common.actions.cancel')}</Button>
      </div>
    </Container>}
    <div className="grid min-w-0 items-start gap-3 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
      <div className="grid min-w-0 gap-3">{(resolved.zones.main ?? []).map(entry => <div key={entry.id} className="min-w-0">{render(entry)}</div>)}</div>
      <div className="grid min-w-0 gap-3">{(resolved.zones.sidebar ?? []).map(entry => <div key={entry.id} className="min-w-0">{render(entry)}</div>)}</div>
    </div>
  </div>
}

const editorialLabels = {
  drafts: 'navigation.home.drafts',
  edited: 'navigation.home.recentlyEdited',
  viewed: 'productivity.recents',
  published: 'navigation.home.recentlyPublished',
} as const
const editorialEmpty = {
  drafts: 'navigation.home.noDrafts',
  edited: 'navigation.home.noRecentEdits',
  published: 'navigation.home.noRecentPublications',
} as const
const editorialScroll = 'max-h-80 sm:max-h-96'

function ContinueWorking({ bootstrap, preferences, stage, locale, onOpen }: {
  bootstrap: DashboardBootstrap
  preferences: HomePreferences
  stage: 'draft' | 'published'
  locale: string | undefined
  onOpen: OpenEditorialEntry
}) {
  const { t } = useTranslation('dashboard')
  const available = editorialTabs.filter(tab => tab === 'viewed' ||
    bootstrap.dashboardEditorialFeed === true && (stage === 'draft' || tab === 'published'))
  const selected = available.find(tab => tab === preferences.editorialTab) ?? available[0] ?? 'viewed'
  const recents = <PreferenceRows entries={preferences.recents} status={preferences.recentStatus}
    empty={t('productivity.noRecents')} scrollClass={editorialScroll} />
  const content = selected === 'viewed' ? recents
    : <EditorialFeed bootstrap={bootstrap} mode={selected} locale={locale} onOpen={onOpen} />
  return <Container className="min-w-0 p-0">
    <Heading level="h2" className="px-4 py-3">{t(available.length > 1 ? 'navigation.home.continueWorking' : editorialLabels[selected])}</Heading>
    {available.length < 2 ? content : <Tabs value={selected} activationMode="manual" onValueChange={value => {
      const tab = available.find(candidate => candidate === value)
      if (tab) preferences.setEditorialTab(tab)
    }}>
      <Tabs.List aria-label={t('navigation.home.continueWorking')} className="mx-4 max-w-[calc(100%-2rem)] justify-center-safe overflow-x-auto [&>*]:shrink-0">
        {available.map(tab => <Tabs.Trigger key={tab} value={tab}>{t(editorialLabels[tab])}</Tabs.Trigger>)}
      </Tabs.List>
      {available.map(tab => <Tabs.Content key={tab} value={tab}>
        {tab === selected && content}
      </Tabs.Content>)}
    </Tabs>}
  </Container>
}

function EditorialFeed({ bootstrap, mode, locale, onOpen }: {
  bootstrap: DashboardBootstrap
  mode: EditorialFeedMode
  locale: string | undefined
  onOpen: OpenEditorialEntry
}) {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const icons = useContext(DashboardModelIconsContext)
  const feed = useQuery({
    queryKey: [...editorialFeedKey, client.recoveryEndpoint, bootstrap.workspaceIdentity, mode, locale],
    queryFn: ({ signal }) => client.editorialFeed(mode, locale, locale === allLocaleOption, signal),
    staleTime: 20_000,
    retry: (count, error) => count < 1 && !isUnavailableResource(error),
  })
  if (feed.isPending) return <div role="status" aria-label={t('common.status.loading')} className="grid gap-3 px-4 py-4">
    <Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/3" />
  </div>
  const entries = isUnavailableResource(feed.error) ? undefined : feed.data?.entries
  return <>
    {feed.isError && <div className="px-4"><InlineError error={message('navigation.home.editorialFeedFailed')}
      retrying={feed.isFetching} retry={() => void feed.refetch()} /></div>}
    {entries && (entries.length ? <ul className={`divide-y divide-border overflow-y-auto overscroll-y-contain border-t border-border ${editorialScroll}`}>
      {entries.map(entry => {
        const model = bootstrap.models.find(item => item.id === entry.model)
        if (!model) return null
        const Icon = dashboardModelIcon(model, icons)
        return <li key={JSON.stringify([entry.model, entry.id])} className="px-2 py-1">
          <button type="button" onClick={() => onOpen(entry, model.singleton, mode)}
            className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-start outline-hidden hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/30">
            <Icon aria-hidden={true} className="size-4 shrink-0 text-muted-foreground" />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <Text as="span" size="small" weight="plus" className="truncate">{model.singleton ? model.label : entry.title ?? t('collections.table.document')}</Text>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {!model.singleton && <span className="min-w-0 truncate">{model.labels?.plural ?? model.label}</span>}
                {entry.locale && <LocaleLabel locale={entry.locale} metadata={bootstrap.localeMetadata} />}
                <time dateTime={entry.occurredAt}>{formatDate(entry.occurredAt, i18n.language)}</time>
              </span>
            </span>
            {entry.status && <DocumentStatus status={entry.status} />}
            <dashboardIcons.control.right aria-hidden="true" className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
          </button>
        </li>
      })}
    </ul> : !feed.isError && <Text size="small" className="px-4 py-3 text-muted-foreground">{t(editorialEmpty[mode])}</Text>)}
  </>
}

function CreatePicker({ models, destinations, onSelect }: {
  models: readonly DashboardModel[]
  destinations: ReadonlyMap<string, WorkspaceNavigationEntry>
  onSelect(model: string): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const needle = search.trim().toLocaleLowerCase(i18n.language)
  const items = models.flatMap(model => {
    const destination = destinations.get(dashboardDestinationKey({ model: model.id }))
    if (!destination) return []
    const { label, icon } = destination
    return [label, model.label, model.labels?.singular, model.labels?.plural, model.id]
      .some(value => value?.toLocaleLowerCase(i18n.language).includes(needle)) ? [{ id: model.id, label, icon }] : []
  }).sort((a, b) => a.label.localeCompare(b.label, i18n.language) || a.id.localeCompare(b.id))

  function changeOpen(next: boolean) {
    setOpen(next)
    if (!next) setSearch('')
  }

  return <Popover open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild><Button type="button" size="sm">{t('common.actions.create')}<dashboardIcons.control.caretDown aria-hidden="true" /></Button></Popover.Trigger>
    <Popover.Content align="end" aria-label={t('navigation.home.createCollection')}
      className="w-72 max-w-[calc(100vw-2rem)] overflow-hidden p-0"
      initialFocus={() => input.current}>
      <Command label={t('navigation.home.createCollection')} shouldFilter={false} loop>
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <CommandInput ref={input} value={search} onValueChange={setSearch} maxLength={120}
            aria-label={t('navigation.home.searchCollections')} />
        </div>
        <CommandList label={t('navigation.home.createCollection')} className="max-h-[min(16rem,40dvh)] overflow-x-hidden overflow-y-auto overscroll-contain p-1">
          {items.length ? items.map(({ id, label, icon: Icon }) => <CommandItem key={id} value={id}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md p-2 text-sm outline-hidden hover:bg-muted aria-selected:bg-muted"
            onSelect={() => { changeOpen(false); onSelect(id) }}>
            {Icon && <Icon aria-hidden={true} className="size-4 shrink-0 text-muted-foreground" />}
            <span className="truncate">{label}</span>
          </CommandItem>) : <Text role="status" size="small" className="px-2 py-3 text-muted-foreground">
            {t(models.length ? 'navigation.home.noMatchingCollections' : 'navigation.home.noCreateCollections')}
          </Text>}
        </CommandList>
      </Command>
    </Popover.Content>
  </Popover>
}

function PreferenceRows({ entries, status = 'ready', empty, emptyDescription, scrollClass }: {
  entries: readonly WorkspacePreferenceEntry[]
  status?: PreferenceStatus
  empty: string
  emptyDescription?: string
  scrollClass: string
}) {
  const { t } = useTranslation('dashboard')
  if (!entries.length) {
    if (status === 'loading') return <div role="status" aria-label={t('common.status.loading')} className="grid gap-3 px-4 py-4">
      <Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/3" />
    </div>
    return <div className="px-4 pb-4 pt-2">
      <Text role={status === 'unavailable' ? 'status' : undefined} size="small" className="text-muted-foreground">
        {status === 'unavailable' ? t('navigation.home.preferencesUnavailable') : empty}
      </Text>
      {status === 'ready' && emptyDescription && <Text size="xsmall" className="mt-1 text-muted-foreground">{emptyDescription}</Text>}
    </div>
  }

  return <>
    {status === 'unavailable' && <Text role="status" size="small" className="px-4 pb-3 text-muted-foreground">
      {t('navigation.home.preferencesUnavailable')}
    </Text>}
    <ul className={`divide-y divide-border overflow-y-auto overscroll-y-contain border-t border-border ${scrollClass}`}>
      {entries.map(({ id, icon: Icon, label, detail, remove, run }) => <li key={id} className="flex min-w-0 items-center gap-1 px-2 py-1">
        <button type="button" onClick={run}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-start outline-hidden hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/30">
            {Icon && <Icon aria-hidden={true} className="size-4 shrink-0 text-muted-foreground" />}
          <span className="grid min-w-0 flex-1 gap-0.5">
            <Text as="span" size="small" weight="plus" className="truncate">{label}</Text>
            {detail && <Text as="span" size="xsmall" className="truncate text-muted-foreground">{detail}</Text>}
          </span>
          <dashboardIcons.control.right aria-hidden="true" className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
        </button>
        {remove && <Tooltip content={t('productivity.unfavorite')}>
          <IconButton type="button" variant="ghost" size="icon-sm" className="shrink-0"
            aria-label={t('navigation.home.removeFavorite', { label })} onClick={remove}>
            <dashboardIcons.action.starred aria-hidden="true" />
          </IconButton>
        </Tooltip>}
      </li>)}
    </ul>
  </>
}

function HomeSavedViews({ models, destinations, stage, actor, onOpen }: {
  models: readonly DashboardModel[]
  destinations: ReadonlyMap<string, WorkspaceNavigationEntry>
  stage: 'draft' | 'published'
  actor: string
  onOpen(model: string, search: SearchState): void
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const prompt = useDashboardPrompt()
  const { views, unavailable } = useMemo(() => {
    const scope = JSON.stringify([client.recoveryEndpoint, actor])
    const views: { model: DashboardModel; view: SavedView }[] = []
    let unavailable = false
    for (const model of models) {
      if (model.singleton) continue
      try {
        const stored = readSavedViews(scope, model.id, legacySavedViewKey(client.recoveryEndpoint, actor, model.id), model.fields)
        views.push(...stored.views.slice(0, 20 - views.length).map(view => ({ model, view })))
        if (views.length >= 20) break
      } catch { unavailable = true }
    }
    return { views, unavailable }
  }, [actor, client.recoveryEndpoint, models])

  if (!views.length && !unavailable) return null
  return <Container className="min-w-0 p-0">
    <Heading level="h2" className="px-4 py-3">{t('navigation.home.savedViews')}</Heading>
    {unavailable && <Text role="status" size="small" className="px-4 pb-3 text-muted-foreground">{t('navigation.home.savedViewsUnavailable')}</Text>}
    {views.length > 0 && <PreferenceRows scrollClass="max-h-72" empty=""
      entries={views.map(({ model, view }) => {
        const destination = destinations.get(dashboardDestinationKey({ model: model.id }))
        return {
          id: JSON.stringify([model.id, view.id]), label: view.name, detail: destination?.label ?? model.label, icon: destination?.icon,
          run: async () => {
            const columns = [...new Set([model.titleField ?? 'id', ...model.fields
              .filter(field => !field.admin?.condition && ['text', 'textarea', 'identifier', 'number', 'checkbox', 'select', 'date', 'datetime'].includes(field.type))
              .map(field => field.name), ...(model.localization !== 'none' ? ['translations'] : []),
            ...(model.publishing ? ['publication-status'] : []), 'updatedAt'])]
            const { state, criteriaUnavailable } = prepareSavedView(view, model.fields, {
              publicationAvailable: model.publishing && stage === 'draft', translationAvailable: model.localization !== 'none',
              publicationTranslationAvailable: model.publishing,
            }, columns)
            if (criteriaUnavailable && !await confirmSavedViewCriteria(prompt, view)) return
            onOpen(model.id, { ...state, savedView: view.id })
          },
        }
      })} />}
  </Container>
}

function RecoveryNotice({ bootstrap, recents, actor, locale }: {
  bootstrap: DashboardBootstrap
  recents: readonly WorkspacePreferenceEntry[]
  actor: string
  locale?: string | undefined
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const canonical = queryClient.getQueryData<DashboardBootstrap>(bootstrapKey)
  const candidates = recents.slice(0, 6).flatMap(entry => {
    const reference = entry.reference
    const model = canonical?.models.find(candidate => candidate.id === reference?.model)
    if (!reference?.id || !model?.publishing || model.upload) return []
    const scope = resolveLocaleScope(bootstrap, model, locale)
    const editorLocale = model.localization !== 'none' && scope.selection === allLocaleOption ? allLocaleOption : scope.activeLocale ?? ''
    return [{ entry: entry.id, document: reference.id, model, editorLocale }]
  })
  const recovery = useQuery({
    queryKey: ['dashboard', 'home-recovery', client.recoveryEndpoint, actor, queryClient.getQueryState(bootstrapKey)?.dataUpdatedAt,
      candidates.map(candidate => [candidate.entry, candidate.editorLocale])],
    enabled: candidates.length > 0 && typeof indexedDB !== 'undefined',
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      const pairs = await Promise.all(candidates.map(async ({ entry, document, model, editorLocale }) =>
        [entry, await recoveryScope(actor, client.recoveryEndpoint, model, document, editorLocale)] as const))
      const active = await activeRecoveryScopes(new Set(pairs.map(([, scope]) => scope)))
      return pairs.filter(([, scope]) => active.has(scope)).map(([entry]) => entry)
    },
  })
  const entry = recovery.isSuccess && recents.find(item => recovery.data.includes(item.id))
  if (recovery.isError) return <InlineError error={message('navigation.home.recoveryUnavailable')}
    retry={() => void recovery.refetch()} retrying={recovery.isFetching} />
  if (!entry) return null
  return <Container className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
    <div className="min-w-0 flex-1">
      <Heading level="h2">{t('navigation.home.attention')}</Heading>
      <Text size="small" className="mt-1 truncate text-muted-foreground">{entry.label}</Text>
    </div>
    <StatusBadge color="orange">{t('navigation.home.recoveryAvailable')}</StatusBadge>
    <Button size="sm" variant="secondary" onClick={entry.run}><dashboardIcons.action.edit aria-hidden />{t('navigation.home.resumeEditing')}</Button>
  </Container>
}
