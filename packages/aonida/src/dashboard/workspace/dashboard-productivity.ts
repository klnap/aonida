import { workspaceAccess } from './workspace-access.js'
import { icons as dashboardIcons } from '../components/icons.js'
import { useHotkeys } from '@tanstack/react-hotkeys'
import type { UseHotkeyDefinition } from '@tanstack/react-hotkeys'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DashboardExtensionsContext, DashboardModelIconsContext, dashboardModelIcon, isActionAvailable } from '../extensions/dashboard-actions.js'
import type { DashboardAction, DashboardActionContext, DashboardShortcut, RegisteredPageAction } from '../extensions/dashboard-actions.js'
import type { CommandEntry, PaletteMode } from '../extensions/dashboard-actions.js'
import { useDashboardClient } from '../api/dashboard-queries.js'
import { useDashboardToast } from '../components/dashboard-toast.js'
import { message } from '../i18n/errors.js'
import type { MediaIdentity } from '@aonida/modules/browser'
import type { DashboardSearchResult } from 'aonida/contracts/dashboard'
import type { DashboardBootstrap, DashboardModel } from 'aonida/contracts/dashboard'
import { referenceKey, useWorkspacePreferences, workspacePreferenceLimit, workspacePreferenceScope } from './workspace-preferences.js'
import type { WorkspaceReference } from './workspace-preferences.js'

type Action = Omit<RegisteredPageAction, 'shortcut'> & { readonly shortcut?: DashboardShortcut | undefined }

export type WorkspaceDestination =
  | { readonly kind: 'home' | 'media' | 'health' | 'trash' | 'playground' }
  | ({ readonly kind: 'asset' } & MediaIdentity)
  | { readonly kind: 'model'; readonly model: string; readonly singleton: boolean; readonly id?: string | undefined }
  | { readonly kind: 'extension' | 'page'; readonly path: string; readonly settings?: true }

export type WorkspaceNavigationEntry = Pick<CommandEntry, 'id' | 'label' | 'icon' | 'detail'> & {
  readonly value: WorkspaceDestination
}

export interface WorkspacePreferenceEntry extends CommandEntry {
  readonly remove?: (() => void) | undefined
  readonly reference?: WorkspaceReference | undefined
}

const navigationShortcuts = [
  { kind: 'home', label: 'navigation.dashboard', shortcut: ['G', 'H'] },
  { kind: 'media', label: 'navigation.media', shortcut: ['G', 'M'] },
  { kind: 'health', label: 'navigation.contentHealth', shortcut: ['G', 'C'] },
  { kind: 'trash', label: 'navigation.trash', shortcut: ['G', 'T'] },
] as const satisfies readonly { kind: WorkspaceDestination['kind']; label: DashboardAction['label']; shortcut: DashboardShortcut }[]

export function useDashboardProductivity(options: {
  readonly bootstrap?: DashboardBootstrap | undefined
  readonly stage: DashboardActionContext['stage']
  readonly surface: DashboardActionContext['surface']
  readonly pathname: string
  readonly model?: DashboardModel | undefined
  readonly documentId?: string | undefined
  readonly openedId?: string | undefined
  readonly locale?: string | undefined
  readonly allLocales: boolean
  readonly navigationLocale?: string | undefined
  readonly destinations: readonly WorkspaceNavigationEntry[]
  readonly canFavorite: boolean
  readonly navigate: (destination: WorkspaceDestination) => void
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const toast = useDashboardToast()
  const extensions = useContext(DashboardExtensionsContext)
  const icons = useContext(DashboardModelIconsContext)
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const [mode, setMode] = useState<PaletteMode>()
  const focus = useRef<HTMLElement | null>(null)
  const { bootstrap, stage, model, openedId, allLocales } = options
  const locale = options.navigationLocale
  const context: DashboardActionContext = {
    surface: options.surface,
    stage,
    model: model?.id,
    documentId: openedId,
    locale: options.locale,
    allLocales,
    canWrite: stage === 'draft' && bootstrap?.mutationsAllowed === true && (options.surface !== 'document' || Boolean(openedId)),
  }
  const searchEnabled = bootstrap?.dashboardSearch === true
  const historyEnabled = searchEnabled && bootstrap?.administrator !== false
  const access = workspaceAccess(bootstrap?.models ?? [], stage)
  const currentScope = JSON.stringify([
    client.recoveryEndpoint, bootstrap?.workspaceIdentity, stage, locale, options.locale, allLocales,
    model?.id, options.documentId, openedId, options.pathname, searchEnabled,
    access.models.map(item => [item.id, item.singleton, Boolean(item.upload)]),
  ])
  const opening = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => opening.current?.abort(), [currentScope])
  const [page, setPage] = useState<{ scope: string; actions: readonly RegisteredPageAction[] }>()
  const register = useCallback((scope: string, actions: readonly RegisteredPageAction[]) => {
    const entry = { scope, actions }
    setPage(entry)
    return () => setPage(current => current === entry ? undefined : current)
  }, [])
  const pendingAction = useRef<{ scope: string; action: string | (() => void) } | undefined>(undefined)
  useEffect(() => {
    pendingAction.current = undefined
    setMode(undefined)
  }, [options.pathname])
  const scope = workspacePreferenceScope(client.recoveryEndpoint, bootstrap?.workspaceIdentity)
  const preferences = useWorkspacePreferences(scope)
  const models = new Map(access.models.map(item => [item.id, item]))
  const documentFavorite = Boolean(options.documentId || model?.singleton)
  const preferenceReference: WorkspaceReference | undefined = model && options.canFavorite && scope
    && (!documentFavorite || historyEnabled && openedId && !model.upload) && (stage !== 'published' || model.publishing)
    ? { model: model.id, ...(documentFavorite ? { id: openedId, locale } : {}) }
    : undefined
  const isFavorite = Boolean(preferenceReference && preferences.favorites.some(item => referenceKey(item) === referenceKey(preferenceReference)))

  useEffect(() => {
    if (historyEnabled && model && !model.upload && openedId) preferences.recordView({ model: model.id, id: openedId, locale })
  }, [scope, historyEnabled, model?.id, openedId, locale])

  const references = [...new Map([...preferences.favorites, ...preferences.recents].filter(item => item.id && models.has(item.model))
    .map(item => [referenceKey(item), { model: item.model, id: item.id!, ...(item.locale ? { locale: item.locale } : {}) }])).entries()]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([, item]) => item)
  const resolved = useQuery({
    queryKey: ['dashboard', 'search-references', scope, stage, locale, allLocales, references],
    queryFn: async ({ signal }) => {
      const first = references.slice(0, workspacePreferenceLimit)
      const second = references.slice(workspacePreferenceLimit)
      const responses = await Promise.all([first, second].filter(ids => ids.length > 0)
        .map(ids => client.resolveSearchReferences({ ids, stage, allLocales, ...(locale ? { locale } : {}) }, signal)))
      return responses.flatMap(response => response.references)
    },
    enabled: historyEnabled && references.length > 0,
    retry: false,
    staleTime: 0,
    gcTime: 30_000,
  })

  function show(next: PaletteMode) {
    if (mode === undefined) focus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setMode(next)
  }

  function afterClose(action: string | (() => void)) {
    opening.current?.abort()
    pendingAction.current = { scope: currentScope, action }
    setMode(undefined)
  }

  function run(action: Action) {
    try {
      if (!isActionAvailable(action, context)) return
      void Promise.resolve(action.run(context)).catch(() => toast.error(message('productivity.actionFailed')))
    } catch {
      toast.error(message('productivity.actionFailed'))
    }
  }

  const palette: Action = { id: 'command-palette', label: 'productivity.palette', icon: dashboardIcons.navigation.search, shortcut: 'Mod+K', run: () => show('commands') }
  const shortcuts: Action = { id: 'keyboard-shortcuts', label: 'productivity.shortcuts', icon: dashboardIcons.navigation.shortcuts, shortcut: 'Mod+/', run: () => show('shortcuts') }
  const favorite: Action = {
    id: 'favorite',
    contexts: ['collection', 'document'],
    label: isFavorite ? 'productivity.unfavorite' : 'productivity.favorite',
    icon: isFavorite ? dashboardIcons.action.starred : dashboardIcons.action.favorite,
    available: () => Boolean(preferenceReference),
    run: () => { if (preferenceReference) preferences.toggleFavorite(preferenceReference) },
  }
  const contributed = extensions.flatMap(extension => (extension.actions ?? []).map(action => ({
    ...action, id: `${extension.id}:${action.id}`,
  })))
  function navigateTo(value: WorkspaceDestination) {
    opening.current?.abort()
    if (mode) afterClose(() => options.navigate(value))
    else options.navigate(value)
  }
  const navigationActions = options.destinations.flatMap(({ id, value, icon }): Action[] => {
    const binding = navigationShortcuts.find(item => item.kind === value.kind)
    return binding ? [{ id, label: binding.label, ...(icon ? { icon } : {}), shortcut: binding.shortcut, run: () => navigateTo(value) }] : []
  })
  const allActions = [palette, shortcuts, favorite, ...contributed, ...(page?.scope === currentScope ? page.actions : []), ...navigationActions]
  const available = allActions.filter(action => isActionAvailable(action, context))

  useHotkeys(available.flatMap((action): UseHotkeyDefinition[] => {
    const hotkey = action.shortcut
    if (!hotkey) return []
    const global = action === palette || action === shortcuts || navigationActions.includes(action)
    const eventTarget = global ? target?.ownerDocument ?? null : target
    const callback = (event: KeyboardEvent) => {
      if (!target || mode || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
      const { activeElement, body } = target.ownerDocument
      // Global shortcuts also work before the Dashboard receives focus.
      if (!target.contains(activeElement) && !(global && activeElement === body && !target.closest('[aria-hidden="true"], [inert]'))) return
      if (activeElement?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="menu"], [role="listbox"], [aria-expanded="true"][aria-haspopup], [aria-hidden="true"]') ||
        !isActionAvailable(action, context)) return
      event.preventDefault()
      run(action)
    }
    return typeof hotkey === 'string'
      ? [{ hotkey, callback, options: { requireReset: true, target: eventTarget } }]
      : [{ hotkey, callback, options: { target: eventTarget } }]
  }), { target, enabled: Boolean(target && !mode), ignoreInputs: true, preventDefault: false, stopPropagation: false })

  const label = (key: DashboardAction['label']) => t(key, {
    defaultValue: t('productivity.commandNotAvailable'),
  })
  function asEntry(action: Action, dismiss = true): CommandEntry {
    return {
      id: action.id, label: label(action.label), icon: action.icon, shortcut: action.shortcut, contexts: action.contexts, destructive: action.destructive, commandBarShortcut: action.commandBarShortcut,
      run: () => {
        if (!isActionAvailable(action, context)) return
        if (dismiss && mode) afterClose(action.id)
        else run(action)
      },
    }
  }
  function destination(entry: Omit<CommandEntry, 'run'>, value: WorkspaceDestination): CommandEntry {
    return { ...entry, run: () => navigateTo(value) }
  }

  const destinations = options.destinations.map(({ value, ...entry }) => destination({
    ...entry, shortcut: navigationActions.find(action => action.id === entry.id)?.shortcut,
  }, value))

  function openDocument(result: Pick<DashboardSearchResult, 'model' | 'id' | 'singleton' | 'stage'>) {
    const model = models.get(result.model)
    if (!searchEnabled || !model || model.upload || model.singleton !== result.singleton || stage !== result.stage) return
    navigateTo({ kind: 'model', model: result.model, singleton: result.singleton, id: result.id })
  }

  function openMedia(asset: MediaIdentity) {
    if (!searchEnabled || stage !== 'draft' || !models.get(asset.model)?.upload) return
    navigateTo({ ...asset, kind: 'asset' })
  }
  function preferenceEntries(list: readonly WorkspaceReference[], kind: 'favorite' | 'recent'): readonly WorkspacePreferenceEntry[] {
    return list.flatMap(item => {
      const model = models.get(item.model)
      if (!model) return []
      const id = `${kind}:${referenceKey(item)}`
      const modelEntry = options.destinations.find(entry => entry.value.kind === 'model' && entry.value.model === model.id)
      const label = modelEntry?.label ?? model.label
      const icon = modelEntry?.icon ?? dashboardModelIcon(model, icons)
      const remove = kind === 'favorite' ? () => preferences.toggleFavorite(item) : undefined
      if (!item.id) return model.singleton ? [] : [{
        ...destination({ id, label, icon, detail: t(model.upload ? 'navigation.home.modelTypes.upload' : 'navigation.home.modelTypes.collection') },
          { kind: 'model', model: model.id, singleton: model.singleton }),
        remove,
      }]
      if (!historyEnabled) return []
      const entry = resolved.isError ? undefined : resolved.data?.find(candidate => candidate.model === item.model && candidate.id === item.id && candidate.stage === stage)
      if (!entry?.available || !model.singleton && !entry.title) return []
      return [{
        id, label: model.singleton ? label : entry.title ?? label,
        detail: model.singleton ? t('navigation.home.modelTypes.singleton') : label, icon, remove,
        reference: { model: item.model, id: item.id, locale: entry.locale },
        run: () => {
          opening.current?.abort()
          const request = new AbortController()
          opening.current = request
          void client.resolveSearchReferences({ ids: [{ model: item.model, id: item.id!, ...(item.locale ? { locale: item.locale } : {}) }], stage, allLocales, ...(locale ? { locale } : {}) }, request.signal)
            .then(response => {
              if (request.signal.aborted) return
              opening.current = null
              const current = response.references[0]
              if (current?.available && (model.singleton || current.title) && current.id === item.id && current.model === item.model && current.stage === stage) {
                if (model.upload) openMedia({ model: current.model, id: current.id })
                else openDocument({
                  model: current.model, id: current.id,
                  singleton: model.singleton, stage: current.stage,
                })
              } else { void resolved.refetch(); toast.info(message('productivity.commandNotAvailable')) }
            }, () => { if (!request.signal.aborted) toast.error(message('productivity.actionFailed')) })
        },
      }]
    })
  }
  const favorites = preferenceEntries(preferences.favorites, 'favorite')
  const recents = preferenceEntries(preferences.recents, 'recent')
  function preferenceStatus(list: readonly WorkspaceReference[]): 'loading' | 'ready' | 'unavailable' {
    if (!scope) return 'unavailable'
    if (!list.some(item => item.id && models.has(item.model))) return 'ready'
    if (!historyEnabled) return 'unavailable'
    if (resolved.isError) return 'unavailable'
    return resolved.isPending ? 'loading' : 'ready'
  }
  return {
    targetRef: setTarget,
    palette: asEntry(palette, false),
    shortcuts: asEntry(shortcuts, false),
    favorites,
    recents,
    editorialTab: preferences.editorialTab,
    setEditorialTab: preferences.setEditorialTab,
    favoriteStatus: preferenceStatus(preferences.favorites),
    recentStatus: historyEnabled ? preferenceStatus(preferences.recents) : 'unavailable' as const,
    workspace: {
      actions: [favorite, ...contributed].filter(action => action.contexts?.includes(context.surface) && context.surface !== 'dashboard' && isActionAvailable(action, context)).map(action => asEntry(action, false)),
      context, scope: currentScope, register, paletteOpen: mode !== undefined,
    },
    overlay: {
      mode,
      onClose: () => { opening.current?.abort(); setMode(undefined) },
      restoreFocus: () => {
        const requested = pendingAction.current
        pendingAction.current = undefined
        const previous = focus.current
        const searchTrigger = [...(target?.querySelectorAll<HTMLElement>('[data-dashboard-search], [data-dashboard-mobile-navigation]') ?? [])]
          .find(element => element.getClientRects().length)
        const returnTarget = previous?.isConnected && target?.contains(previous) && previous.getClientRects().length
          ? previous : searchTrigger
        if (requested?.scope === currentScope) {
          queueMicrotask(() => {
            if (typeof requested.action === 'function') requested.action()
            else {
              const action = allActions.find(item => item.id === requested.action)
              if (action) run(action)
            }
          })
        }
        return returnTarget
      },
      context,
      searchEnabled,
      searchLocale: locale,
      allLocales,
      searchScope: JSON.stringify([scope, bootstrap?.accessScope]),
      localeMetadata: bootstrap?.localeMetadata,
      models,
      destinations,
      actions: available.filter(action => action.id !== palette.id && !navigationActions.includes(action)).map(action => asEntry(action)),
      shortcuts: available.filter(action => action.shortcut || ('commandBarShortcut' in action && action.commandBarShortcut)).map(action => asEntry(action, false)),
      favorites,
      recents,
      onDocument: openDocument,
      onMedia: openMedia,
    },
  }
}
