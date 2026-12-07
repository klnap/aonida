import { Shortcut } from '../../components/shortcut.js'
// Adapted from Medusa v2.23.1 dashboard/src/components/search/search.tsx
// and packages/dashboard/src/components/layout/user-menu/user-menu.tsx.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
import { IconArrowBackUp as ArrowUturnLeft, IconSearch as MagnifyingGlass, IconLoader2 as Spinner, IconChevronDown as TriangleDownMini, IconX as XMark } from '@tabler/icons-react'
import { cn as clx } from 'cn'
import { Badge } from '../../components/ui/badge.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { InputGroup, InputGroupAddon, InputGroupButton } from '../../components/ui/input-group.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import { Dialog } from '@base-ui/react/dialog'
import { Fragment, useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useDashboardClient } from '../../core/api/dashboard-queries.js'
import { DashboardModelIconsContext, dashboardModelIcon } from '../../core/extensions/dashboard-actions.js'
import type { CommandBarShortcut, CommandEntry, DashboardActionContext, DashboardActionIcon, DashboardActionSurface, DashboardShortcut, PaletteMode } from '../../core/extensions/dashboard-actions.js'
import { InlineError } from '../../components/dashboard-states.js'
import { localeName } from '../../components/locale-label.js'
import type { MediaIdentity } from '@aonida/backend/browser'
import type { DashboardSearchResult } from '@aonida/backend/dashboard-contract'
import type { DashboardBootstrap, DashboardModel } from '@aonida/backend/dashboard-contract'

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
  readonly preferencesEnabled: boolean
  readonly onDocument: (result: DashboardSearchResult) => void
  readonly onMedia: (asset: MediaIdentity) => void
}

type ResultGroup = { id: string; label: string; rows: readonly CommandEntry[]; empty?: string | undefined }

const centeredDialog = 'flex w-full min-w-0 flex-col overflow-hidden bg-popover text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/5 duration-100 outline-none dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none'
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

function SearchDialog(props: PaletteProps & { open: boolean }) {
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const icons = useContext(DashboardModelIconsContext)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [area, setArea] = useState('all')
  const [activeResult, setActiveResult] = useState('')
  const term = query.trim()
  const matches = useEntryMatcher(term)
  const stage = props.context.stage
  const { searchLocale: locale, allLocales } = props
  const staticGroups: ResultGroup[] = [
    { id: 'recents', label: t('productivity.recents'), rows: props.recents, empty: props.preferencesEnabled ? t('productivity.noRecents') : undefined },
    { id: 'navigation', label: t('productivity.destinations'), rows: props.destinations },
    { id: 'actions', label: t('productivity.actions'), rows: props.actions },
    { id: 'favorites', label: t('productivity.favorites'), rows: props.favorites, empty: props.preferencesEnabled ? t('productivity.noFavorites') : undefined },
  ]
  const availableModels = props.searchEnabled ? [...props.models.values()].filter(model => model.searchable !== false) : []
  const areas = [
    { id: 'all', label: t('productivity.allAreas') },
    ...availableModels.filter(model => !model.upload).map(model => ({ id: `model:${model.id}`, label: model.labels?.plural ?? model.label })),
    ...(availableModels.some(model => model.upload) && stage === 'draft' ? [{ id: 'media', label: t('navigation.media') }] : []),
    ...staticGroups.filter(group => group.rows.length).map(({ id, label }) => ({ id, label })),
  ]
  const selectedArea = areas.find(option => option.id === area) ?? areas[0]!
  const scope = selectedArea.id
  const contentSearch = props.open && props.searchEnabled && /[\p{L}\p{N}]/u.test(term) &&
    (scope === 'all' || scope === 'media' || scope.startsWith('model:'))
  const activeTerm = contentSearch && term === debounced ? debounced : ''

  useEffect(() => {
    if (!props.open) return
    const timeout = setTimeout(() => setDebounced(term), 220)
    return () => clearTimeout(timeout)
  }, [term, props.open])

  const search = useQuery({
    queryKey: ['dashboard', 'global-search', props.searchScope, stage, locale, allLocales, scope, activeTerm],
    queryFn: ({ signal }) => client.searchDashboard({ q: activeTerm, stage, allLocales, scope, ...(locale ? { locale } : {}) }, signal),
    enabled: Boolean(activeTerm),
    retry: false,
    gcTime: 30_000,
  })

  const contentRows: CommandEntry[] = activeTerm && !search.isError ? (search.data?.results ?? []).flatMap(result => {
    const model = props.models.get(result.model)
    const media = result.kind === 'media'
    if (!model || model.searchable === false || Boolean(model.upload) !== media ||
        model.singleton !== result.singleton || result.stage !== stage) return []
    return [{
      id: `${result.kind}:${result.model}:${result.id}`, label: result.title, icon: dashboardModelIcon(model, icons),
      detail: [scope === 'all' ? model.labels?.singular ?? model.label : undefined,
        result.locale ? localeName(result.locale, props.localeMetadata) : undefined].filter(Boolean).join(' · ') || undefined,
      run: () => { if (media) props.onMedia(result); else props.onDocument(result) },
    }]
  }) : []
  const groups: ResultGroup[] = [
    { id: 'content', label: scope === 'all' ? t('productivity.searchResults') : selectedArea.label, rows: contentRows },
    ...staticGroups.filter(group => scope === 'all' || scope === group.id)
      .map(group => ({ ...group, rows: group.rows.filter(matches), empty: term ? undefined : group.empty })),
  ]
  const pending = contentSearch && (!activeTerm || search.isFetching)
  const failed = activeTerm && search.isError ? search : undefined
  const truncated = Boolean(activeTerm && search.data?.truncated)
  const rows = groups.flatMap(group => group.rows)
  const selection = rows.some(row => row.id === activeResult) ? activeResult : rows[0]?.id ?? ''
  const hasRows = rows.length > 0

  function setScope(next: string) {
    setArea(next)
    setActiveResult('')
    listRef.current?.scrollTo({ top: 0 })
  }
  function changeQuery(value: string) {
    setQuery(value)
    setActiveResult('')
    listRef.current?.scrollTo({ top: 0 })
  }

  return <Dialog.Root modal open={props.open} onOpenChange={open => { if (!open) props.onClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/45 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
      <Dialog.Viewport className="rhea fixed inset-0 z-[61] flex items-center justify-center overflow-y-auto overscroll-contain p-2 sm:p-4">
      <Dialog.Popup dir={i18n.dir()} data-slot="dialog-content" className={clx(centeredDialog, 'max-h-[calc(100dvh-1rem)] max-w-2xl rounded-3xl')}
        initialFocus={inputRef}
        finalFocus={() => {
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
        <Dialog.Title className="sr-only">{t('productivity.palette')}</Dialog.Title>
        <Dialog.Description className="sr-only">{t('productivity.searchDescription')}</Dialog.Description>
        <Command value={selection} onValueChange={setActiveResult} shouldFilter={false} vimBindings={false} label={t(props.searchEnabled ? 'productivity.search' : 'productivity.searchActions')} data-slot="command" className="flex size-full min-h-0 flex-col overflow-hidden rounded-3xl bg-popover p-1 text-popover-foreground">
          <div className="shrink-0 border-b border-border" onKeyDown={event => {
            if (event.target !== inputRef.current) event.stopPropagation()
          }}>
            <div className="p-1">
              <DropdownMenu dir={i18n.dir()}>
                <DropdownMenu.Trigger asChild>
                  <button type="button" className="max-w-full rounded-md outline-hidden focus-visible:ring-3 focus-visible:ring-ring/30"
                    aria-label={t('productivity.searchArea', { area: selectedArea.label })}>
                    <Badge size="2xsmall" className="max-w-full cursor-pointer transition-colors hover:bg-accent">
                      <span className="min-w-0 truncate">{selectedArea.label}</span>
                      <TriangleDownMini className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    </Badge>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="start"
                  onKeyDown={event => event.stopPropagation()} onCloseAutoFocus={event => { event.preventDefault(); inputRef.current?.focus() }}>
                  <DropdownMenu.RadioGroup value={selectedArea.id} onValueChange={setScope}>
                    {areas.map(option => <Fragment key={option.id}>
                      <DropdownMenu.RadioItem value={option.id} textValue={option.label}><span className="wrap-anywhere">{option.label}</span></DropdownMenu.RadioItem>
                      {option.id === 'all' && <DropdownMenu.Separator />}
                    </Fragment>)}
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu>
            </div>
            <div data-slot="command-input-wrapper" className="p-1 pb-0">
              <InputGroup className="h-8! bg-input/50">
                <Command.Input ref={inputRef} data-slot="input-group-control" value={query} onValueChange={changeQuery} maxLength={120}
                placeholder={t('productivity.searchPlaceholder')} aria-label={t(props.searchEnabled ? 'productivity.search' : 'productivity.searchActions')}
                className="w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50" />
                <InputGroupAddon>
                  {selectedArea.id === 'all' ? <MagnifyingGlass className="size-4 shrink-0 opacity-50" aria-hidden="true" />
                    : <InputGroupButton size="icon-xs" aria-label={t('productivity.allAreas')} onClick={() => {
                      setScope('all')
                      inputRef.current?.focus()
                    }}><ArrowUturnLeft aria-hidden="true" /></InputGroupButton>}
                </InputGroupAddon>
                {(pending || query) && <InputGroupAddon align="inline-end">
                  {pending && <Spinner aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
                  {query && <InputGroupButton onClick={() => {
                    changeQuery('')
                    inputRef.current?.focus()
                  }}>{t('productivity.clearSearch')}</InputGroupButton>}
                </InputGroupAddon>}
              </InputGroup>
            </div>
          </div>
          <Command.List ref={listRef} label={t('productivity.searchResults')} data-slot="command-list" className="no-scrollbar h-72 min-h-0 scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none">
            {groups.map(group => group.rows.length ? <Command.Group key={group.id} heading={group.label}
              data-slot="command-group" className="overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground">
              {group.rows.map(entry => <Command.Item key={entry.id} value={entry.id} onSelect={entry.run}
                data-slot="command-item" className="group/command-item relative flex min-h-7 cursor-default items-center gap-2 rounded-xl px-2 py-1.5 text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-2xl data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground">
                {entry.icon && <entry.icon className="shrink-0 text-muted-foreground" aria-hidden={true} />}
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.detail && <span className="max-w-1/3 truncate text-muted-foreground">{entry.detail}</span>}
                <Shortcut shortcut={entry.shortcut} commandBarShortcut={entry.commandBarShortcut} />
              </Command.Item>)}
            </Command.Group> : group.empty ? <div key={group.id} className="px-2 pt-3">
              <Text size="xsmall" weight="plus" className="text-muted-foreground">{group.label}</Text>
              <Text size="small" className="py-2 text-muted-foreground">{group.empty}</Text>
            </div> : null)}
            {failed && <div className="px-2"><InlineError error={failed.error} retrying={failed.isFetching} retry={() => void failed.refetch()} /></div>}
            <div role="status">
              {pending && !failed && <Text size="small" className={hasRows ? 'sr-only' : 'px-2 pt-3 text-muted-foreground'}>{t('productivity.searching')}</Text>}
              {!pending && !failed && !hasRows && <div className="flex min-h-32 flex-col items-center justify-center gap-y-3 px-2 py-6 text-center text-muted-foreground sm:min-h-[236px]">
                <MagnifyingGlass aria-hidden="true" />
                <Text size="small" weight="plus" leading="compact">{t(term ? 'productivity.noMatches' : 'productivity.searchPrompt')}</Text>
              </div>}
              {!pending && !failed && truncated && <Text size="small" className="px-2 pt-3 text-muted-foreground">{t('productivity.searchLimited')}</Text>}
            </div>
          </Command.List>
        </Command>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-border bg-background px-4 py-3 text-muted-foreground">
          <div className="flex items-center gap-x-2">
            <Text size="xsmall" leading="compact">{t('productivity.destinations')}</Text>
            <div className="flex items-center gap-x-1">
              <Shortcut commandBarShortcut="ArrowDown" />
              <Shortcut commandBarShortcut="ArrowUp" />
            </div>
          </div>
          <div aria-hidden="true" className="h-3 w-px bg-input" />
          <div className="flex items-center gap-x-2">
            <Text size="xsmall" leading="compact">{t('productivity.openResult')}</Text>
            <Shortcut commandBarShortcut="Enter" />
          </div>
        </div>
      </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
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
  const listRef = useRef<HTMLUListElement>(null)
  const matches = useEntryMatcher(query.trim())
  const rows = entries.filter(matches)
  return <Dialog.Root modal open={open} onOpenChange={next => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/45 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
      <Dialog.Viewport className="rhea fixed inset-0 z-[61] flex items-center justify-center overflow-y-auto overscroll-contain p-2 sm:p-4">
      <Dialog.Popup dir={i18n.dir()} aria-describedby={undefined}
        className={clx(centeredDialog, 'max-h-[min(612px,calc(100dvh-1rem))] max-w-[560px] rounded-3xl')}
        initialFocus={inputRef}
        finalFocus={() => { setQuery(''); return restoreFocus() }}
        onKeyDown={event => {
          if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
            event.preventDefault()
            event.preventBaseUIHandler()
          }
        }}>
        <div className="flex shrink-0 flex-col gap-y-3 border-b border-border px-6 py-4">
          <div className="flex items-center justify-between gap-x-2">
            <Dialog.Title render={<Heading />}>{t('productivity.shortcuts')}</Dialog.Title>
            <div className="flex shrink-0 items-center gap-x-2">
              <Shortcut commandBarShortcut="Escape" />
              <Dialog.Close render={<IconButton type="button" size="icon-sm" variant="ghost" aria-label={t('common.actions.close')}><XMark aria-hidden="true" /></IconButton>} />
            </div>
          </div>
          <Input ref={inputRef} type="search" value={query} onChange={event => {
            setQuery(event.target.value)
            listRef.current?.scrollTo({ top: 0 })
          }} aria-label={t('productivity.searchShortcuts')} />
        </div>
        <ul ref={listRef} className="min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain">
          {rows.map(entry => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 py-3 text-muted-foreground">
            <Text size="small" className="min-w-0 wrap-anywhere">{entry.label}</Text>
            <Shortcut shortcut={entry.shortcut} commandBarShortcut={entry.commandBarShortcut} />
          </li>)}
          {!rows.length && <li className="px-6 py-3"><Text size="small" role="status" className="text-muted-foreground">{t('productivity.noMatches')}</Text></li>}
        </ul>
      </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}
