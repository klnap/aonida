import { SearchTagDialog } from '../components/native-tags.js'
import { Icon } from '../components/ui/icon.js'
import { Shortcut } from '../components/shortcut.js'
// Adapted from Medusa v2.23.1 dashboard/src/components/search/search.tsx
// and packages/dashboard/src/components/layout/user-menu/user-menu.tsx.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
import { icons as dashboardIcons } from '../components/icons.js'
import { Button } from '../components/ui/button.js'
import { IconButton } from '../components/ui/button.js'
import { SearchInput } from '../components/ui/search-input.js'
import { Spinner } from '../components/ui/spinner.js'
import { DropdownMenu } from '../components/ui/dropdown-menu.js'
import { Heading } from '../components/ui/typography.js'
import { Text } from '../components/ui/typography.js'
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { useQuery } from '@tanstack/react-query'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '../components/ui/command.js'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.js'
import { Fragment, useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useDashboardClient } from '../api/dashboard-queries.js'
import { DashboardModelIconsContext, dashboardModelIcon } from '../extensions/dashboard-actions.js'
import type { CommandEntry, DashboardActionContext, DashboardActionIcon, PaletteMode } from '../extensions/dashboard-actions.js'
import { InlineError } from '../components/dashboard-states.js'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../components/ui/empty.js'
import { localeName } from '../components/locale-label.js'
import type { MediaIdentity } from '@aonida/modules/browser'
import type { DashboardSearchResult } from 'aonida/contracts/dashboard'
import type { DashboardBootstrap, DashboardModel } from 'aonida/contracts/dashboard'

interface PaletteProps {
  readonly mode: PaletteMode | undefined
  readonly onClose: () => void
  readonly restoreFocus: () => HTMLElement | undefined
  readonly context: DashboardActionContext
  readonly searchEnabled: boolean
  readonly searchLocale?: string | undefined
  readonly allLocales: boolean
  readonly searchScope?: string | undefined
  readonly localeMetadata?: DashboardBootstrap['localeMetadata']
  readonly models: ReadonlyMap<string, DashboardModel>
  readonly destinations: readonly CommandEntry[]
  readonly actions: readonly CommandEntry[]
  readonly shortcuts: readonly CommandEntry[]
  readonly favorites: readonly CommandEntry[]
  readonly recents: readonly CommandEntry[]
  readonly onDocument: (result: DashboardSearchResult) => void
  readonly onMedia: (asset: MediaIdentity) => void
}

type ResultGroup = { id: string; icon: DashboardActionIcon; label: string; rows: readonly CommandEntry[] }

const shortcutDisplay = { separatorToken: '' } as const


function useEntryMatcher(term: string) {
  const { t, i18n } = useTranslation('dashboard')
  const formatShortcut = useFormatForDisplay()
  const normalize = (value: string) => value.toLocaleLowerCase(i18n.language)
  const needle = normalize(term)
  return (entry: CommandEntry) => {
    if (!needle) return true
    const shortcut = entry.shortcut
    return [entry.label, entry.detail, shortcut && formatShortcut(shortcut, { useSymbols: false }),
      shortcut && formatShortcut(shortcut, { ...shortcutDisplay, sequenceSeparator: ` ${t('productivity.shortcutThen')} ` }),
      entry.commandBarShortcut === 'Escape' ? t('productivity.escapeKey') : entry.commandBarShortcut,
    ].some(value => value && normalize(value).includes(needle))
  }
}

export function CommandPalette(props: PaletteProps) {
  return <>
    <SearchDialog {...props} open={props.mode === 'commands'} />
    <ShortcutsDialog open={props.mode === 'shortcuts'} entries={props.shortcuts} onClose={props.onClose} restoreFocus={props.restoreFocus} />
  </>
}

function matchedLabel(label: string, query: string) {
  const term = query.replace(/^"|"$/g, '')
  if (!term) return label
  const match = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(label)
  if (!match) return label
  return <>{label.slice(0, match.index)}<mark className="bg-ui-bg-highlight text-inherit">{match[0]}</mark>{label.slice(match.index + match[0].length)}</>
}

function SearchDialog(props: PaletteProps & { open: boolean }) {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const icons = useContext(DashboardModelIconsContext)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [tagId, setTagId] = useState<string>()
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [area, setArea] = useState('all')
  const [activeResult, setActiveResult] = useState('')
  const term = query.trim()
  const matches = useEntryMatcher(term)
  const stage = props.context.stage
  const { searchLocale: locale, allLocales } = props
  const staticGroups: ResultGroup[] = [
    { id: 'recents', icon: dashboardIcons.navigation.recent, label: t('productivity.recents'), rows: props.recents },
    { id: 'navigation', icon: dashboardIcons.navigation.dashboard, label: t('productivity.destinations'), rows: props.destinations },
    { id: 'actions', icon: dashboardIcons.action.configure, label: t('productivity.actions'), rows: props.actions },
    { id: 'favorites', icon: dashboardIcons.action.favorite, label: t('productivity.favorites'), rows: props.favorites },
  ]
  const availableModels = props.searchEnabled ? [...props.models.values()].filter(model => model.searchable !== false) : []
  const areas = [
    { id: 'all', label: t('productivity.allAreas'), icon: dashboardIcons.navigation.search },
    ...availableModels.filter(model => !model.upload).map(model => ({ id: `model:${model.id}`, label: model.labels?.plural ?? model.label, icon: dashboardModelIcon(model, icons) })),
    ...(availableModels.some(model => model.upload) && stage === 'draft' ? [{ id: 'media', label: t('navigation.media'), icon: dashboardIcons.navigation.media }] : []),
    ...staticGroups.filter(group => group.rows.length).map(({ id, label, icon }) => ({ id, label, icon })),
  ]
  const selectedArea = areas.find(option => option.id === area) ?? areas[0]!
  const scope = area
  const contentSearch = selectedArea.id === area && props.open && props.searchEnabled && [...term].length >= 2 && /[\p{L}\p{N}]/u.test(term) &&
    (scope === 'all' || scope === 'media' || scope.startsWith('model:'))
  const activeTerm = contentSearch && term === debounced ? debounced : ''

  useEffect(() => {
    if (!props.open) return
    const timeout = setTimeout(() => setDebounced(term), 220)
    return () => clearTimeout(timeout)
  }, [term, props.open])

  const target = scope.startsWith('model:') ? { model: scope.slice(6) } : { scope: scope === 'media' ? 'media' as const : 'all' as const }
  const scopeKey = JSON.stringify([props.searchScope, stage, locale, allLocales, target, activeTerm])
  const [searchWindow, setWindow] = useState<{ key: string; pagination: import('@aonida/sdk/contracts').PaginationInput }>()
  const pagination = searchWindow?.key === scopeKey ? searchWindow.pagination : undefined
  const search = useQuery({
    queryKey: ['dashboard', 'global-search', props.searchScope, stage, locale, allLocales, target, activeTerm, pagination],
    queryFn: ({ signal }) => client.searchDashboard({ q: activeTerm, stage, allLocales, ...(pagination ? { pagination } : {}), ...target, ...(locale ? { locale } : {}) }, signal),
    enabled: Boolean(activeTerm),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })

  const contentRows: CommandEntry[] = activeTerm && !search.isError ? (search.data?.results ?? []).flatMap(result => {
    const model = props.models.get(result.model)
    const media = result.kind === 'media'
    if (!model || model.searchable === false || Boolean(model.upload) !== media ||
        model.singleton !== result.singleton || result.stage !== stage) return []
    return [{
      id: `${result.kind}:${result.model}:${result.id}`, label: result.title, icon: dashboardModelIcon(model, icons),
      detail: [scope === 'all' ? (media ? t('navigation.media') : model.labels?.singular ?? model.label) : undefined,
        result.locale ? localeName(result.locale, props.localeMetadata) : undefined].filter(Boolean).join(' · ') || undefined,
      run: () => { if (media) props.onMedia(result); else props.onDocument(result) },
    }]
  }) : []
  const tagRows: CommandEntry[] = activeTerm && !search.isError ? (search.data?.tags ?? []).map(tag => ({
    id: 'tag:' + tag.id, label: tag.name, run: () => { props.onClose(); setTagId(tag.id) },
  })) : []
  const groups: ResultGroup[] = [
    { id: 'tags', icon: dashboardIcons.navigation.search, label: t('nativeTags.title'), rows: tagRows },
    { id: 'content', icon: selectedArea.icon, label: scope === 'all' ? t('productivity.searchResults') : selectedArea.label, rows: contentRows },
    ...staticGroups.filter(group => scope === 'all' || scope === group.id)
      .map(group => ({ ...group, rows: group.rows.filter(matches) })),
  ]
  const pending = contentSearch && (!activeTerm || search.isFetching)
  const failed = activeTerm && search.isError ? search : undefined
  const info = search.data?.pagination
  function navigateResults(direction: 'prev' | 'next') {
    if (!info || !info.nav.has[direction]) return
    const pagination = info.mode === 'page' ? { page: info.nav.pages[direction]! }
      : { mode: 'cursor' as const, ...(direction === 'prev' ? { before: info.nav.cursors.prev! } : { after: info.nav.cursors.next! }) }
    setWindow({ key: scopeKey, pagination })
    setActiveResult('')
    listRef.current?.scrollTo({ top: 0 })
  }
  const rows = groups.flatMap(group => group.rows)
  const selection = rows.some(row => row.id === activeResult) ? activeResult : rows[0]?.id ?? ''
  const hasRows = rows.length > 0

  function setScope(next: string) {
    setWindow(undefined)
    setArea(next)
    setActiveResult('')
    listRef.current?.scrollTo({ top: 0 })
  }
  function changeQuery(value: string) {
    setWindow(undefined)
    setQuery(value)
    setActiveResult('')
    listRef.current?.scrollTo({ top: 0 })
  }

  if (tagId) return <SearchTagDialog id={tagId} close={() => { setTagId(undefined); setQuery(''); setDebounced(''); setArea('all') }} />
  return <Dialog modal open={props.open} onOpenChange={open => { if (!open) props.onClose() }}>
      <DialogContent dir={i18n.dir()}
        viewportClassName="px-2 pt-2 pb-[calc(var(--palette-offset)+0.5rem)] sm:px-4 [--palette-offset:min(12dvh,7rem)]" className="h-[30rem] max-w-2xl border border-ui-border-base ring-0"
        initialFocus={inputRef}
        finalFocus={() => {
          setWindow(undefined)
          setArea('all')
          setQuery('')
          setDebounced('')
          setActiveResult('')
          return props.restoreFocus()
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
            event.preventDefault()
            event.preventBaseUIHandler()
          }
        }}>
        <DialogDescription className="sr-only">{t('productivity.searchDescription')}</DialogDescription>
        <DialogHeader className="px-4 py-2.5 sm:px-5 max-sm:[&_[data-slot=kbd]]:hidden">
          <DialogTitle>{t('productivity.palette')}</DialogTitle>
        </DialogHeader>
        <Command value={selection} onValueChange={setActiveResult} shouldFilter={false} vimBindings={false} label={t(props.searchEnabled ? 'productivity.search' : 'productivity.searchActions')} data-slot="command" className="flex min-h-0 flex-1 flex-col overflow-clip">
          <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-ui-border-base px-4 py-3 sm:gap-3 sm:px-5" onKeyDown={event => {
            if (event.target !== inputRef.current && event.key !== 'Escape') event.stopPropagation()
          }}>
            <CommandInput ref={inputRef} value={query} onValueChange={changeQuery} maxLength={120}
              aria-label={t(props.searchEnabled ? 'productivity.search' : 'productivity.searchActions')} className="min-w-0 flex-1" />
            <span className="flex size-4 shrink-0 items-center justify-center text-ui-fg-subtle">{pending && <Spinner />}</span>
            {query && <IconButton type="button" size="xsmall" variant="ghost" aria-label={t('productivity.clearSearch')} onClick={() => {
              changeQuery('')
              inputRef.current?.focus()
            }}><Icon icon={dashboardIcons.control.close} /></IconButton>}
            {scope !== 'all' && <IconButton type="button" size="xsmall" variant="ghost" aria-label={t('productivity.allAreas')} onClick={() => {
              setScope('all')
              inputRef.current?.focus()
            }}><Icon icon={dashboardIcons.navigation.back} /></IconButton>}
            <DropdownMenu dir={i18n.dir()}>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="sm" variant="secondary" className="min-w-0 max-w-[38%] gap-1.5 bg-transparent px-2 text-xs sm:max-w-44 sm:px-2.5"
                  aria-label={t('productivity.searchArea', { area: selectedArea.label })}>
                  <span className="min-w-0 truncate">{selectedArea.label}</span>
                  <Icon icon={dashboardIcons.control.selector} className="text-ui-fg-subtle" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" sideOffset={6} className="w-48 min-w-0"
                onKeyDown={event => event.stopPropagation()} onCloseAutoFocus={event => { event.preventDefault(); inputRef.current?.focus() }}>
                <DropdownMenu.RadioGroup value={selectedArea.id} onValueChange={setScope}>
                  {areas.map(option => <Fragment key={option.id}>
                    <DropdownMenu.RadioItem value={option.id} textValue={option.label}><Icon icon={option.icon} /><span className="wrap-anywhere">{option.label}</span></DropdownMenu.RadioItem>
                    {option.id === 'all' && areas.length > 1 && <DropdownMenu.Separator />}
                  </Fragment>)}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu>
          </div>
          <DialogBody padding={false}
            viewportProps={{
              ref: listRef,
              render: <CommandList label={t('productivity.searchResults')} />,
              className: 'scroll-py-2 overscroll-contain',
            }}
            contentClassName="px-3 py-3 sm:px-4">
            {groups.map(group => group.rows.length ? <CommandGroup key={group.id} heading={group.label}
              data-slot="command-group" className="overflow-hidden pb-3 text-ui-fg-base **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:pb-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:text-ui-fg-subtle">
              {group.rows.map(entry => <CommandItem key={entry.id} value={entry.id} onSelect={entry.run}
                variant={entry.destructive ? "destructive" : "default"} className="min-h-9 cursor-pointer px-3 py-2">
                {entry.icon && <Icon icon={entry.icon} />}
                <span className="min-w-0 flex-1 truncate">{matchedLabel(entry.label, term)}</span>
                {entry.detail && <span className="max-w-1/3 truncate text-ui-fg-subtle">{entry.detail}</span>}
                <Shortcut shortcut={entry.shortcut} commandBarShortcut={entry.commandBarShortcut} className="flex shrink-0 items-center gap-1" />
              </CommandItem>)}
            </CommandGroup> : null)}
            {failed && <div className="px-2"><InlineError error={failed.error} retrying={failed.isFetching} retry={() => void failed.refetch()} /></div>}
            <div role="status">
              {pending && !failed && <Text size="small" className={hasRows ? 'sr-only' : 'px-2 pt-3 text-ui-fg-subtle'}>{t('productivity.searching')}</Text>}
              {!pending && !failed && !hasRows && <Empty className="min-h-32 gap-2 rounded-none border-0 p-6 text-ui-fg-subtle sm:min-h-[236px]">
                <EmptyHeader>
                  <EmptyMedia><Icon icon={dashboardIcons.navigation.search} size={20} /></EmptyMedia>
                  <EmptyTitle className="text-sm tracking-normal text-ui-fg-base">{t(term ? 'productivity.noMatches' : 'productivity.searchPrompt')}</EmptyTitle>
                </EmptyHeader>
                {term && <EmptyDescription>{t('productivity.searchDescription')}</EmptyDescription>}
              </Empty>}
              {!pending && !failed && info && (info.nav.has.prev || info.nav.has.next) && <div className="flex justify-end gap-2 px-2 pt-3">
                <Button type="button" size="sm" variant="secondary" disabled={!info.nav.has.prev} onClick={() => navigateResults('prev')}>{t('common.actions.previous')}</Button>
                <Button type="button" size="sm" variant="secondary" disabled={!info.nav.has.next} onClick={() => navigateResults('next')}>{t('common.actions.next')}</Button>
              </div>}
            </div>
          </DialogBody>
        </Command>
        <DialogFooter className="gap-x-4 gap-y-1 px-4 py-2.5 text-ui-fg-subtle sm:px-5">
          <div className="flex items-center gap-1.5">
            <Shortcut commandBarShortcut="ArrowUp" />
            <Shortcut commandBarShortcut="ArrowDown" />
            <Text size="xsmall" leading="compact">{t('productivity.navigateResults')}</Text>
          </div>
          <div className="flex items-center gap-1.5">
            <Shortcut commandBarShortcut="Enter" />
            <Text size="xsmall" leading="compact">{t('productivity.openResult')}</Text>
          </div>
        </DialogFooter>
      </DialogContent>
  </Dialog>
}

export function ShortcutsDialog({ open, entries, onClose, restoreFocus }: {
  open: boolean
  entries: readonly CommandEntry[]
  onClose(): void
  restoreFocus(): HTMLElement | undefined
}) {
  const { t, i18n } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const matches = useEntryMatcher(query.trim())
  const rows = entries.filter(matches)
  return <Dialog modal open={open} onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent dir={i18n.dir()} aria-describedby={undefined} viewportClassName="p-2 sm:p-4"
        className="max-h-[min(612px,100%)] max-w-[560px]"
        initialFocus={inputRef}
        finalFocus={() => { setQuery(''); return restoreFocus() }}
        onKeyDown={event => {
          if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
            event.preventDefault()
            event.preventBaseUIHandler()
          }
        }}>
        <DialogHeader>
          <DialogTitle render={<Heading />}>{t('productivity.shortcuts')}</DialogTitle>
        </DialogHeader>
        <div className="shrink-0 border-b border-ui-border-base px-6 py-3">
          <SearchInput ref={inputRef} value={query} onChange={event => {
            setQuery(event.target.value)
            listRef.current?.scrollTo({ top: 0 })
          }} aria-label={t('productivity.searchShortcuts')} />
        </div>
        <DialogBody padding={false} viewportProps={{ ref: listRef }}>
          <ul className="divide-y divide-ui-border-base">
            {rows.map(entry => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 py-3 text-ui-fg-subtle">
              <Text size="small" className="min-w-0 wrap-anywhere">{entry.label}</Text>
              <Shortcut shortcut={entry.shortcut} commandBarShortcut={entry.commandBarShortcut} />
            </li>)}
            {!rows.length && <li className="px-6 py-3"><Text size="small" role="status" className="text-ui-fg-subtle">{t('productivity.noMatches')}</Text></li>}
          </ul>
        </DialogBody>
      </DialogContent>
  </Dialog>
}
