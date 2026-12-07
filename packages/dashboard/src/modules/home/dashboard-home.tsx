import { useContext, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDownMini, ChevronRight, MagnifyingGlass, StarSolid } from '@medusajs/icons'
import { Button, Container, Heading, IconButton, Popover, Skeleton, StatusBadge, Tabs, Text, Tooltip } from '@medusajs/ui'
import { Command } from 'cmdk'
import { Page } from '../../layouts/page.js'
import { DocumentStatus, PageHeading } from '../content/editorial-components.js'
import { InlineError } from '../../components/dashboard-states.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { bootstrapKey, editorialFeedKey, useDashboardClient } from '../../core/api/dashboard-queries.js'
import type { SearchState } from '../../core/api/dashboard-queries.js'
import type { WorkspaceNavigationEntry, WorkspacePreferenceEntry } from '../../core/workspace/dashboard-productivity.js'
import type { DashboardBootstrap, DashboardModel } from '@klnap/cms-backend/dashboard-contract'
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
import { formatDate } from '../../components/dashboard-format.js'
import { editorialTabs } from '../../core/workspace/workspace-preferences.js'
import type { EditorialTab } from '../../core/workspace/workspace-preferences.js'
import type { EditorialFeedEntry, EditorialFeedMode } from '@klnap/cms-backend/browser'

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
    <div className="grid min-w-0 items-start gap-3 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
      <ContinueWorking bootstrap={bootstrap} preferences={preferences} stage={stage} locale={locale} onOpen={onEditorialEntry} />
      <div className="grid min-w-0 gap-3">
        <Container className="min-w-0 p-0">
          <Heading level="h2" className="px-4 py-3">{t('productivity.favorites')}</Heading>
          <PreferenceRows entries={preferences.favorites} status={preferences.favoriteStatus} empty={t('productivity.noFavorites')}
            emptyDescription={t('navigation.home.favoritesHelp')} scrollClass="max-h-72" />
        </Container>
        {bootstrap.recoveryIdentity && <HomeSavedViews models={models} destinations={destinations} stage={stage}
          actor={bootstrap.recoveryIdentity} onOpen={onSavedView} />}
      </div>
    </div>
  </Page>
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
      <Tabs.List aria-label={t('navigation.home.continueWorking')} className="max-w-full overflow-x-auto px-3 [&>*]:shrink-0">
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
    {entries && (entries.length ? <ul className={`divide-y divide-ui-border-base overflow-y-auto overscroll-y-contain border-t border-ui-border-base ${editorialScroll}`}>
      {entries.map(entry => {
        const model = bootstrap.models.find(item => item.id === entry.model)
        if (!model) return null
        const Icon = dashboardModelIcon(model, icons)
        return <li key={JSON.stringify([entry.model, entry.id])} className="px-2 py-1">
          <button type="button" onClick={() => onOpen(entry, model.singleton, mode)}
            className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-start outline-hidden hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus">
            <Icon aria-hidden={true} className="size-4 shrink-0 text-ui-fg-subtle" />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <Text as="span" size="small" weight="plus" className="truncate">{model.singleton ? model.label : entry.title ?? t('collections.table.document')}</Text>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 txt-xsmall text-ui-fg-subtle">
                {!model.singleton && <span className="min-w-0 truncate">{model.labels?.plural ?? model.label}</span>}
                {entry.locale && <LocaleLabel locale={entry.locale} metadata={bootstrap.localeMetadata} />}
                <time dateTime={entry.occurredAt}>{formatDate(entry.occurredAt, i18n.language)}</time>
              </span>
            </span>
            {entry.status && <DocumentStatus status={entry.status} />}
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ui-fg-muted rtl:rotate-180" />
          </button>
        </li>
      })}
    </ul> : !feed.isError && <Text size="small" className="px-4 py-3 text-ui-fg-subtle">{t(editorialEmpty[mode])}</Text>)}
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
    <Popover.Trigger asChild><Button type="button" size="small">{t('common.actions.create')}<ChevronDownMini aria-hidden="true" /></Button></Popover.Trigger>
    <Popover.Content align="end" aria-label={t('navigation.home.createCollection')}
      className="w-72 max-w-[calc(100vw-2rem)] overflow-hidden p-0"
      onOpenAutoFocus={event => {
        if (!input.current) return
        event.preventDefault()
        input.current.focus()
      }}>
      <Command label={t('navigation.home.createCollection')} shouldFilter={false} loop>
        <div className="flex items-center gap-2 border-b border-ui-border-base px-3 py-2">
          <MagnifyingGlass aria-hidden="true" className="size-4 shrink-0 text-ui-fg-muted" />
          <Command.Input ref={input} value={search} onValueChange={setSearch} maxLength={120}
            placeholder={t('navigation.home.searchCollections')} aria-label={t('navigation.home.searchCollections')}
            className="h-7 min-w-0 flex-1 rounded-sm bg-transparent txt-small outline-hidden placeholder:text-ui-fg-muted focus-visible:shadow-borders-focus" />
        </div>
        <Command.List label={t('navigation.home.createCollection')} className="max-h-[min(16rem,40dvh)] overflow-x-hidden overflow-y-auto overscroll-contain p-1">
          {items.length ? items.map(({ id, label, icon: Icon }) => <Command.Item key={id} value={id}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md p-2 txt-small outline-hidden hover:bg-ui-bg-base-hover aria-selected:bg-ui-bg-base-hover"
            onSelect={() => { changeOpen(false); onSelect(id) }}>
            {Icon && <Icon aria-hidden={true} className="size-4 shrink-0 text-ui-fg-subtle" />}
            <span className="truncate">{label}</span>
          </Command.Item>) : <Text role="status" size="small" className="px-2 py-3 text-ui-fg-subtle">
            {t(models.length ? 'navigation.home.noMatchingCollections' : 'navigation.home.noCreateCollections')}
          </Text>}
        </Command.List>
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
      <Text role={status === 'unavailable' ? 'status' : undefined} size="small" className="text-ui-fg-subtle">
        {status === 'unavailable' ? t('navigation.home.preferencesUnavailable') : empty}
      </Text>
      {status === 'ready' && emptyDescription && <Text size="xsmall" className="mt-1 text-ui-fg-muted">{emptyDescription}</Text>}
    </div>
  }

  return <>
    {status === 'unavailable' && <Text role="status" size="small" className="px-4 pb-3 text-ui-fg-subtle">
      {t('navigation.home.preferencesUnavailable')}
    </Text>}
    <ul className={`divide-y divide-ui-border-base overflow-y-auto overscroll-y-contain border-t border-ui-border-base ${scrollClass}`}>
      {entries.map(({ id, icon: Icon, label, detail, remove, run }) => <li key={id} className="flex min-w-0 items-center gap-1 px-2 py-1">
        <button type="button" onClick={run}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-start outline-hidden hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus">
            {Icon && <Icon aria-hidden={true} className="size-4 shrink-0 text-ui-fg-subtle" />}
          <span className="grid min-w-0 flex-1 gap-0.5">
            <Text as="span" size="small" weight="plus" className="truncate">{label}</Text>
            {detail && <Text as="span" size="xsmall" className="truncate text-ui-fg-subtle">{detail}</Text>}
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ui-fg-muted rtl:rotate-180" />
        </button>
        {remove && <Tooltip content={t('productivity.unfavorite')}>
          <IconButton type="button" variant="transparent" size="small" className="shrink-0"
            aria-label={t('navigation.home.removeFavorite', { label })} onClick={remove}>
            <StarSolid aria-hidden="true" />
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
        const stored = readSavedViews(scope, model.id, legacySavedViewKey(client.recoveryEndpoint, actor, model.id))
        views.push(...stored.views.slice(0, 20 - views.length).map(view => ({ model, view })))
        if (views.length >= 20) break
      } catch { unavailable = true }
    }
    return { views, unavailable }
  }, [actor, client.recoveryEndpoint, models])

  if (!views.length && !unavailable) return null
  return <Container className="min-w-0 p-0">
    <Heading level="h2" className="px-4 py-3">{t('navigation.home.savedViews')}</Heading>
    {unavailable && <Text role="status" size="small" className="px-4 pb-3 text-ui-fg-subtle">{t('navigation.home.savedViewsUnavailable')}</Text>}
    {views.length > 0 && <PreferenceRows scrollClass="max-h-72" empty=""
      entries={views.map(({ model, view }) => {
        const destination = destinations.get(dashboardDestinationKey({ model: model.id }))
        return {
          id: JSON.stringify([model.id, view.id]), label: view.name, detail: destination?.label ?? model.label, icon: destination?.icon,
          run: async () => {
            const columns = [...new Set([model.titleField ?? 'id', ...model.fields
              .filter(field => !field.admin?.condition && ['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime'].includes(field.type))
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
    const scope = resolveLocaleScope(bootstrap, model, locale === allLocaleOption ? locale : reference.locale ?? locale)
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
      <Text size="small" className="mt-1 truncate text-ui-fg-subtle">{entry.label}</Text>
    </div>
    <StatusBadge color="orange">{t('navigation.home.recoveryAvailable')}</StatusBadge>
    <Button size="small" variant="secondary" onClick={entry.run}>{t('navigation.home.resumeEditing')}</Button>
  </Container>
}
