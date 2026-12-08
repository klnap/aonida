import { Shortcut } from '../../components/shortcut.js'
// Adapted from Medusa v2.23.1 dashboard/src/components/search/search.tsx
// and packages/dashboard/src/components/layout/user-menu/user-menu.tsx.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
import { icons as dashboardIcons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Spinner } from '../../components/ui/spinner.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { useQuery } from '@tanstack/react-query'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '../../components/ui/command.js'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog.js'
import { Fragment, useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useDashboardClient } from '../../core/api/dashboard-queries.js'
import { DashboardModelIconsContext, dashboardModelIcon } from '../../core/extensions/dashboard-actions.js'
import type { CommandBarShortcut, CommandEntry, DashboardActionContext, DashboardActionIcon, DashboardActionSurface, DashboardShortcut, PaletteMode } from '../../core/extensions/dashboard-actions.js'
import { InlineError } from '../../components/dashboard-states.js'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../components/ui/empty.js'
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
  readonly onDocument: (result: DashboardSearchResult) => void
  readonly onMedia: (asset: MediaIdentity) => void
}

type ResultGroup = { id: string; label: string; rows: readonly CommandEntry[] }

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
    { id: 'recents', label: t('productivity.recents'), rows: props.recents },
    { id: 'navigation', label: t('productivity.destinations'), rows: props.destinations },
    { id: 'actions', label: t('productivity.actions'), rows: props.actions },
    { id: 'favorites', label: t('productivity.favorites'), rows: props.favorites },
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
      detail: [scope === 'all' ? (media ? t('navigation.media') : model.labels?.singular ?? model.label) : undefined,
        result.locale ? localeName(result.locale, props.localeMetadata) : undefined].filter(Boolean).join(' · ') || undefined,
      run: () => { if (media) props.onMedia(result); else props.onDocument(result) },
    }]
  }) : []
  const groups: ResultGroup[] = [
    { id: 'content', label: scope === 'all' ? t('productivity.searchResults') : selectedArea.label, rows: contentRows },
    ...staticGroups.filter(group => scope === 'all' || scope === group.id)
      .map(group => ({ ...group, rows: group.rows.filter(matches) })),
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

  return <Dialog modal open={props.open} onOpenChange={open => { if (!open) props.onClose() }}>
      <DialogContent dir={i18n.dir()}
        viewportClassName="px-2 pt-2 pb-[calc(var(--palette-offset)+0.5rem)] sm:px-4 [--palette-offset:min(12dvh,7rem)]" className="h-[30rem] max-w-2xl border border-border ring-0"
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
        <DialogDescription className="sr-only">{t('productivity.searchDescription')}</DialogDescription>
        <DialogHeader className="px-4 py-2.5 sm:px-5 max-sm:[&_[data-slot=kbd]]:hidden">
          <DialogTitle>{t('productivity.palette')}</DialogTitle>
        </DialogHeader>
        <Command value={selection} onValueChange={setActiveResult} shouldFilter={false} vimBindings={false} label={t(props.searchEnabled ? 'productivity.search' : 'productivity.searchActions')} data-slot="command" className="flex min-h-0 flex-1 flex-col overflow-clip">
          <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 py-3 sm:gap-3 sm:px-5" onKeyDown={event => {
            if (event.target !== inputRef.current && event.key !== 'Escape') event.stopPropagation()
          }}>
            <dashboardIcons.navigation.search className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
            <CommandInput ref={inputRef} data-slot="command-input" value={query} onValueChange={changeQuery} maxLength={120}
              placeholder={t('productivity.searchPlaceholder')} aria-label={t(props.searchEnabled ? 'productivity.search' : 'productivity.searchActions')}
              className="h-8 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground" />
            {pending && <Spinner className="shrink-0 text-muted-foreground" />}
            {query && <IconButton type="button" size="icon-xs" variant="ghost" aria-label={t('productivity.clearSearch')} onClick={() => {
              changeQuery('')
              inputRef.current?.focus()
            }}><dashboardIcons.control.close aria-hidden="true" /></IconButton>}
            {scope !== 'all' && <IconButton type="button" size="icon-xs" variant="ghost" aria-label={t('productivity.allAreas')} onClick={() => {
              setScope('all')
              inputRef.current?.focus()
            }}><dashboardIcons.navigation.back aria-hidden="true" /></IconButton>}
            <DropdownMenu dir={i18n.dir()}>
              <DropdownMenu.Trigger asChild>
                <Button type="button" size="sm" variant="outline" className="min-w-0 max-w-[38%] gap-1.5 bg-transparent px-2 text-xs sm:max-w-44 sm:px-2.5"
                  aria-label={t('productivity.searchArea', { area: selectedArea.label })}>
                  <span className="min-w-0 truncate">{selectedArea.label}</span>
                  <dashboardIcons.control.selector className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" sideOffset={6} className="w-48 min-w-0"
                onKeyDown={event => event.stopPropagation()} onCloseAutoFocus={event => { event.preventDefault(); inputRef.current?.focus() }}>
                <DropdownMenu.RadioGroup value={selectedArea.id} onValueChange={setScope}>
                  {areas.map(option => <Fragment key={option.id}>
                    <DropdownMenu.RadioItem value={option.id} textValue={option.label}><span className="wrap-anywhere">{option.label}</span></DropdownMenu.RadioItem>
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
              data-slot="command-group" className="overflow-hidden pb-3 text-foreground **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:pb-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground">
              {group.rows.map(entry => <CommandItem key={entry.id} value={entry.id} onSelect={entry.run}
                data-slot="command-item" className="group/command-item relative flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 text-sm outline-hidden select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-foreground/5 data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground">
                {entry.icon && <entry.icon className="shrink-0 text-muted-foreground" aria-hidden={true} />}
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.detail && <span className="max-w-1/3 truncate text-muted-foreground">{entry.detail}</span>}
                <Shortcut shortcut={entry.shortcut} commandBarShortcut={entry.commandBarShortcut} className="flex shrink-0 items-center gap-1" />
              </CommandItem>)}
            </CommandGroup> : null)}
            {failed && <div className="px-2"><InlineError error={failed.error} retrying={failed.isFetching} retry={() => void failed.refetch()} /></div>}
            <div role="status">
              {pending && !failed && <Text size="small" className={hasRows ? 'sr-only' : 'px-2 pt-3 text-muted-foreground'}>{t('productivity.searching')}</Text>}
              {!pending && !failed && !hasRows && <Empty className="min-h-32 gap-2 rounded-none border-0 p-6 text-muted-foreground sm:min-h-[236px]">
                <EmptyHeader>
                  <EmptyMedia><dashboardIcons.navigation.search className="size-5" aria-hidden="true" /></EmptyMedia>
                  <EmptyTitle className="text-sm font-medium tracking-normal text-foreground">{t(term ? 'productivity.noMatches' : 'productivity.searchPrompt')}</EmptyTitle>
                </EmptyHeader>
                {term && <EmptyDescription>{t('productivity.searchDescription')}</EmptyDescription>}
              </Empty>}
              {!pending && !failed && truncated && <Text size="small" className="px-2 pt-3 text-muted-foreground">{t('productivity.searchLimited')}</Text>}
            </div>
          </DialogBody>
        </Command>
        <DialogFooter className="gap-x-4 gap-y-1 px-4 py-2.5 text-muted-foreground sm:px-5">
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
        <div className="shrink-0 border-b border-border px-6 py-3">
          <Input ref={inputRef} type="search" value={query} onChange={event => {
            setQuery(event.target.value)
            listRef.current?.scrollTo({ top: 0 })
          }} aria-label={t('productivity.searchShortcuts')} />
        </div>
        <DialogBody padding={false} viewportProps={{ ref: listRef }}>
          <ul className="divide-y divide-border">
            {rows.map(entry => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 py-3 text-muted-foreground">
              <Text size="small" className="min-w-0 wrap-anywhere">{entry.label}</Text>
              <Shortcut shortcut={entry.shortcut} commandBarShortcut={entry.commandBarShortcut} />
            </li>)}
            {!rows.length && <li className="px-6 py-3"><Text size="small" role="status" className="text-muted-foreground">{t('productivity.noMatches')}</Text></li>}
          </ul>
        </DialogBody>
      </DialogContent>
  </Dialog>
}
