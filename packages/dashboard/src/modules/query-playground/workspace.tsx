import { icons } from '../../components/icons.js'
import { cn as clx } from 'cn'
import { Shortcut } from '../../components/shortcut.js'
import { StatusBadge } from '../../components/status-badge.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { formatFileSize } from '../../components/dashboard-format.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { ScrollArea } from '../../components/ui/scroll-area.js'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { useBlocker, useRouter } from '@tanstack/react-router'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { Preset, PresetGroup, QueryPlaygroundData } from '@aonida/backend/browser'
import type { DashboardMessageKey } from '../../i18n/types.js'
import type { DashboardClient } from '../../core/api/client.js'
import { ShortcutsDialog } from '../search/command-palette.js'
import { ContextActions } from '../../components/context-actions.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { DashboardMessageError, message } from '../../i18n/errors.js'
import { dismissEditorPopup, QueryEditor } from './editor.js'
import type { EditorPosition } from './editor.js'
import { QueryResult } from './result.js'
import { createSession } from './session.js'
import type { WorkspaceSession } from './session.js'
import { bytes, formatQuerySource, parseQuerySource, QuerySyntaxError, SOURCE_BYTES, VARIABLES_BYTES } from './syntax.js'
import { WordWrap, WorkspaceSeparator, queryPanelHeader } from './workspace-controls.js'
import type { QueryWorkspaceSnapshot } from './workspace-state.js'
import { examples, QueryValidationError, validateQuery } from './validation.js'

type Copy = NonNullable<QueryWorkspaceSnapshot['working']>[string]
type NameAction = { action: 'createPreset' | 'renamePreset' | 'duplicatePreset' | 'createGroup' | 'renameGroup'; id?: string; version?: number; initial: string }
const empty = '{}'
const isEmpty = (source: string) => !source.trim() || /^\{\s*\}$/.test(source.trim())
const runShortcut = 'Mod+Enter'
const saveShortcut = 'Mod+S'
const libraryRow = 'h-9 min-w-0 justify-start gap-2 px-2.5 font-normal aria-pressed:bg-foreground/5 aria-pressed:font-medium'
const libraryHeading = 'px-2.5 pb-1.5 text-muted-foreground'
const freshId = () => 'new:' + crypto.randomUUID()
const fromPreset = (preset: Preset): Copy => ({ queryId: preset.id, name: preset.name, querySource: preset.source,
  variablesSource: preset.variables, baseVersion: preset.version, updatedAt: Date.now() })
const newCopy = (name: string, querySource = empty, variablesSource = empty): Copy =>
  ({ queryId: null, name, querySource, variablesSource, baseVersion: null, updatedAt: Date.now() })
const executionStatusMessages = {
  idle: 'developer.queryPlayground.execution.ready',
  running: 'developer.queryPlayground.execution.running',
  done: 'developer.queryPlayground.execution.done',
  cancelled: 'developer.queryPlayground.execution.cancelled',
  failed: 'developer.queryPlayground.execution.failed',
} as const

function confirmsPresetAction(action: Record<string, unknown>, before: QueryPlaygroundData, after: QueryPlaygroundData): boolean {
  const id = typeof action.id === 'string' ? action.id : undefined
  const previous = before.presets.find(item => item.id === id)
  const current = after.presets.find(item => item.id === id)
  const priorVersion = typeof action.version === 'number' ? action.version : previous?.version
  switch (action.action) {
    case 'updatePreset': return Boolean(current && typeof priorVersion === 'number' && current.version > priorVersion &&
      current.source === action.source && current.variables === action.variables)
    case 'renamePreset': return Boolean(current && typeof priorVersion === 'number' && current.version > priorVersion && current.name === action.name)
    case 'favoritePreset': return Boolean(current && typeof priorVersion === 'number' && current.version > priorVersion && current.isFavorite === action.isFavorite)
    case 'movePreset': return Boolean(current && typeof priorVersion === 'number' && current.version > priorVersion && current.groupId === action.groupId)
    case 'deletePreset': return !current
    case 'deleteGroup': return !after.groups.some(item => item.id === id)
    default: return false
  }
}

export default function QueryPlayground({ scope, holder, client, onClose, restoreFocus }: {
  scope: string; holder: RefObject<WorkspaceSession | undefined>; client: DashboardClient
  onClose(): void; restoreFocus(event: Event): void
}) {
  const { t } = useTranslation('dashboard')
  const ask = useDashboardPrompt()
  const [session, setSession] = useState<WorkspaceSession>()
  const [data, setData] = useState<QueryPlaygroundData>()
  const [snapshot, setSnapshot] = useState<QueryWorkspaceSnapshot>()
  const [loadError, setLoadError] = useState(false)
  const [retry, setRetry] = useState(0)
  const closing = useRef(false)
  const hasPendingWrite = () => session?.hasPendingPresetWrite === true
  useBlocker({ enableBeforeUnload: hasPendingWrite, shouldBlockFn: hasPendingWrite })
  useEffect(() => {
    if (holder.current?.scope !== scope) {
      holder.current?.dispose()
      holder.current = createSession(scope)
    }
    const current = holder.current
    setSession(current)
    const controller = new AbortController()
    setLoadError(false)
    void Promise.all([current.load(), client.queryPlayground(controller.signal)]).then(([saved, library]) => {
      if (!controller.signal.aborted) {
        current.applyVisibility(library.schema)
        setSnapshot(saved)
        setData(library)
      }
    }, () => { if (!controller.signal.aborted) { current.results.clear(); setLoadError(true) } })
    return () => { controller.abort(); current.cancel(); void current.flush() }
  }, [client, holder, retry, scope])
  async function close() {
    if (closing.current) return
    closing.current = true
    let dismissed = false
    try {
      await session?.waitForPresetWrites()
      session?.cancel()
      if (session && !await session.flush() && !await ask(t => ({ title: t('developer.queryPlayground.recoveryFailed'), description: t('developer.queryPlayground.closeInMemory'),
        confirmText: t('developer.queryPlayground.close'), confirmIcon: icons.control.close, cancelText: t('common.actions.cancel') }))) return
      dismissed = true
      onClose()
    } finally {
      if (!dismissed) closing.current = false
    }
  }
  return <FocusModal open onOpenChange={open => { if (!open) void close() }}>
    <FocusModal.Content onCloseAutoFocus={restoreFocus} onEscapeKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return }
      if (!(event.target instanceof Element)) return
      const dialog = event.target.closest('[role="dialog"]')
      if (dialog?.querySelector('[data-query-resizing]') || dismissEditorPopup(event.target, event.nativeEvent)) event.preventDefault()
    }}>
      {session && data && snapshot ? <Workspace initial={data} recovered={snapshot} session={session} holder={holder} client={client} canWrite={() => !closing.current} /> : <>
        <FocusModal.Header>
          <FocusModal.Title asChild><Heading level="h2">{t('developer.queryPlayground.title')}</Heading></FocusModal.Title>
          <FocusModal.Description className="sr-only">{t('developer.queryPlayground.description')}</FocusModal.Description>
        </FocusModal.Header>
        <FocusModal.Body className="grid place-items-center" aria-busy={!loadError}>
          {loadError ? <div role="alert" className="grid justify-items-center gap-2"><Text>{t('developer.queryPlayground.unavailable')}</Text>
            <Button onClick={() => setRetry(value => value + 1)}><icons.action.refresh aria-hidden />{t('developer.queryPlayground.retry')}</Button></div> : <Text role="status">{t('developer.queryPlayground.loading')}</Text>}
        </FocusModal.Body></>}
    </FocusModal.Content>
  </FocusModal>
}

function Workspace({ initial, recovered, session, holder, client, canWrite }: {
  initial: QueryPlaygroundData; recovered: QueryWorkspaceSnapshot; session: WorkspaceSession
  holder: RefObject<WorkspaceSession | undefined>; client: DashboardClient; canWrite(): boolean
}) {
  const { t, i18n } = useTranslation('dashboard')
  const ask = useDashboardPrompt()
  const toast = useDashboardToast()
  const router = useRouter()
  const [data, setData] = useState(initial)
  const [active, setActive] = useState(() => recovered.active && (recovered.working?.[recovered.active] ||
    initial.presets.some(item => item.id === recovered.active)) ? recovered.active : freshId())
  const activeRef = useRef(active)
  const [copies, setCopies] = useState<Record<string, Copy>>(() => Object.fromEntries(Object.entries(recovered.working ?? {}).filter(([id, value]) => {
    const saved = initial.presets.find(item => item.id === id)
    // A previous session may have persisted the working copy before its confirmed save response arrived.
    return !saved || saved.source !== value.querySource || saved.variables !== value.variablesSource
  })))
  const copiesRef = useRef(copies)
  copiesRef.current = copies
  const [layout, setLayout] = useState(() => ({
    ...recovered.layout, sidebarOpen: recovered.layout?.sidebarOpen ?? true, variablesOpen: recovered.layout?.variablesOpen ?? true,
    sidebarWidth: recovered.layout?.sidebarWidth ?? 248, editorWidth: recovered.layout?.editorWidth ?? 52, variablesHeight: recovered.layout?.variablesHeight ?? 180,
    queryWrap: recovered.layout?.queryWrap ?? false, variablesWrap: recovered.layout?.variablesWrap ?? false, responseWrap: recovered.layout?.responseWrap ?? false,
  }))
  const positions = useRef({ ...recovered.positions })
  const [search, setSearch] = useState('')
  const [collapsedMatches, setCollapsedMatches] = useState<string[]>([])
  const [nameAction, setNameAction] = useState<NameAction>()
  const [name, setName] = useState('')
  const [feedback, setFeedback] = useState<DashboardMessageKey>()
  const [storageFailed, setStorageFailed] = useState(!session.persistenceAvailable)
  const [pendingMutation, setPendingMutation] = useState<string>()
  const busy = pendingMutation !== undefined
  const [status, setStatus] = useState<'idle' | 'running' | 'done' | 'cancelled' | 'failed'>('idle')
  const [validation, setValidation] = useState<DashboardMessageKey>()
  const [diagnostic, setDiagnostic] = useState<QuerySyntaxError | undefined>()
  const [draftEpoch, setDraftEpoch] = useState(0)
  const generation = useRef(0)
  const libraryGeneration = useRef(0)
  const writing = useRef(false)
  const running = useRef(false)
  const sidebar = useRef<HTMLDivElement>(null)
  const tooltipParent = useRef<HTMLDivElement>(null)
  const sidebarId = useId()
  const queryPaneId = useId()
  const variablesPaneId = useId()
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const shortcutButton = useRef<HTMLButtonElement>(null)
  const workspaceTarget = useCallback((node: HTMLDivElement | null) => { setTarget(node?.closest<HTMLElement>('[role="dialog"]') ?? null) }, [])
  const restoredSidebar = useRef(recovered.layout?.sidebarScrollTop ?? 0)
  const mounted = useRef(false)
  const preset = data.presets.find(item => item.id === active)
  const copy = copies[active] ?? (preset ? fromPreset(preset) : newCopy(t('developer.queryPlayground.untitled')))
  const conflict = copy.baseVersion !== null && preset?.version !== copy.baseVersion
  const completed = session.results.get(active)
  const dirty = !preset || copy.querySource !== preset.source || copy.variablesSource !== preset.variables || conflict
  const outdated = Boolean(completed && (completed.source !== copy.querySource || completed.variables !== copy.variablesSource))
  const untouched = !preset && isEmpty(copy.querySource) && isEmpty(copy.variablesSource)
  const starters = useMemo(() => examples(data.schema), [data.schema])
  const recovery = useRef<QueryWorkspaceSnapshot>(recovered)

  function persist() {
    recovery.current = { active, working: copies, positions: positions.current, layout: { ...layout, sidebarScrollTop: restoredSidebar.current } }
    session.update(recovery.current, available => { if (mounted.current) setStorageFailed(!available) })
  }
  function updateCopies(update: (previous: Record<string, Copy>) => Record<string, Copy>) {
    const next = update(copiesRef.current)
    copiesRef.current = next
    setCopies(next)
    recovery.current = { ...recovery.current, active: activeRef.current, working: next, positions: positions.current,
      layout: { ...layout, sidebarScrollTop: restoredSidebar.current } }
    session.update(recovery.current, available => { if (mounted.current) setStorageFailed(!available) })
  }
  useEffect(() => { persist() }, [active, copies, layout])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      session.cancel()
      void session.flush()
    }
  }, [session])
  useEffect(() => { if (sidebar.current) sidebar.current.scrollTop = restoredSidebar.current }, [layout.sidebarOpen])
  useEffect(() => {
    if (untouched) {
      setDiagnostic(undefined)
      setValidation(undefined)
      return
    }
    const timer = setTimeout(() => {
      try {
        const body = parseQuerySource(copy.querySource, copy.variablesSource)
        setDiagnostic(undefined)
        try { validateQuery(JSON.parse(body), data.schema); setValidation(undefined) }
        catch (error) { setValidation(`developer.queryPlayground.validation.${error instanceof QueryValidationError ? error.code : 'invalidQuery'}`) }
      } catch (error) {
        setValidation(undefined)
        if (error instanceof QuerySyntaxError) setDiagnostic(error)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [copy.querySource, copy.variablesSource, data.schema, untouched])

  function drop(id: string) {
    updateCopies(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)))
  }
  function select(id: string) {
    activeRef.current = id
    generation.current++
    session.cancel()
    running.current = false
    setStatus('idle')
    setDiagnostic(undefined)
    setValidation(undefined)
    setFeedback(undefined)
    setNameAction(undefined)
    setActive(id)
    recovery.current = { ...recovery.current, active: id, working: copiesRef.current, positions: positions.current,
      layout: { ...recovery.current.layout, sidebarScrollTop: restoredSidebar.current } }
    session.update(recovery.current, available => { if (mounted.current) setStorageFailed(!available) })
  }
  async function openSavedQuery(id: string) {
    const canOpen = () => holder.current === session && !session.hasPendingPresetWrite &&
      (!mounted.current || !writing.current && canWrite())
    if (!canOpen()) return false
    const request = ++libraryGeneration.current
    const latest = await client.queryPlayground()
    if (!canOpen() || request !== libraryGeneration.current) return false
    const saved = latest.presets.find(item => item.id === id)
    if (!saved) throw new DashboardMessageError('errors.notFound')
    if (!mounted.current) {
      const current = await session.load()
      if (!canOpen() || request !== libraryGeneration.current) return false
      const destination = new URL(router.state.location.publicHref, window.location.origin)
      if (destination.searchParams.has('queryPlayground')) return false
      session.update({ ...current, active: saved.id }, () => undefined)
      destination.searchParams.set('queryPlayground', 'true')
      await router.navigate({ href: destination.pathname + destination.search + destination.hash, resetScroll: false })
      return true
    }
    setData(latest)
    select(saved.id)
    return true
  }
  function notifySavedQuery(id: string) {
    toast.success(message('developer.queryPlayground.presets.savedToast'), {
      contextAction: { label: message('common.actions.openQuery'), run: () => openSavedQuery(id) },
    })
  }
  function start(querySource?: string, variablesSource?: string) {
    const id = freshId()
    if (Object.keys(copies).length >= 8) { setFeedback('developer.queryPlayground.draftLimit'); return }
    updateCopies(previous => ({ ...previous, [id]: newCopy(t('developer.queryPlayground.untitled'), querySource, variablesSource) }))
    select(id)
  }
  function edit(kind: 'query' | 'variables', source: string, position: EditorPosition) {
    const key = active + ':' + kind
    const recent = Object.entries(positions.current).filter(([id]) => id !== key)
    recent.push([key, position])
    positions.current = Object.fromEntries(recent.slice(-16))
    persist()
    if (bytes(source) > (kind === 'query' ? SOURCE_BYTES : VARIABLES_BYTES)) { setFeedback('developer.queryPlayground.sourceLimit'); return }
    if (source === (kind === 'query' ? copy.querySource : copy.variablesSource)) return
    if (feedback === 'developer.queryPlayground.execution.invalidSource' || feedback?.startsWith('developer.queryPlayground.validation.')) setFeedback(undefined)
    if (!copies[active] && Object.keys(copies).length >= 8) { setFeedback('developer.queryPlayground.draftLimit'); setDraftEpoch(value => value + 1); return }
    const next = { ...copy, ...(kind === 'query' ? { querySource: source } : { variablesSource: source }), updatedAt: Date.now() }
    updateCopies(previous => ({ ...previous, [active]: next }))
  }
  function format(kind: 'query' | 'variables') {
    try {
      const current = kind === 'query' ? copy.querySource : copy.variablesSource
      edit(kind, formatQuerySource(current, kind), positions.current[active + ':' + kind] ?? { anchor: 0, head: 0, top: 0, left: 0 })
    } catch { setFeedback('developer.queryPlayground.formatFailed') }
  }
  async function run() {
    if (running.current) return
    let body: string
    try {
      body = parseQuerySource(copy.querySource, copy.variablesSource)
      if (body === empty) {
        setFeedback('developer.queryPlayground.validation.invalidQuery')
        return
      }
    } catch (error) {
      if (error instanceof QuerySyntaxError) setDiagnostic(error)
      setFeedback(error instanceof QuerySyntaxError ? 'developer.queryPlayground.execution.invalidSource' : `developer.queryPlayground.validation.${error instanceof QueryValidationError ? error.code : 'invalidQuery'}`)
      return
    }
    const ownership = ++generation.current
    running.current = true
    setFeedback(undefined)
    setStatus('running')
    try {
      const outcome = await session.run(active, body, copy.querySource, copy.variablesSource)
      if (mounted.current && ownership === generation.current) setStatus(outcome)
    } catch (error) {
      if (mounted.current && ownership === generation.current) { setStatus('failed'); setFeedback(error instanceof Error && error.message === 'limit' ? 'developer.queryPlayground.execution.responseLimit' : 'developer.queryPlayground.execution.requestFailed') }
    } finally {
      if (ownership === generation.current) running.current = false
    }
  }
  function cancel() {
    generation.current++
    session.cancel()
    running.current = false
    setStatus('cancelled')
  }
  async function mutation(action: Record<string, unknown> & { action: string }, after?: (result: QueryPlaygroundData, createdPresetId?: string) => void) {
    if (writing.current || !canWrite()) return
    libraryGeneration.current++
    writing.current = true
    setPendingMutation(action.action)
    setFeedback(undefined)
    const operation = (async () => {
      try {
        const changes = await client.updateQueryPlayground(action)
        if (mounted.current) {
          const { createdPresetId, ...library } = changes
          const updated = { ...data, ...library }
          setData(updated)
          after?.(updated, createdPresetId)
        }
      } catch (error) {
        const rawStatus = error && typeof error === 'object' && 'status' in error ? error.status : undefined
        const code = typeof rawStatus === 'number' ? rawStatus : 0
        const reconcile = code === 409 || code === 404 || code === 0 || code === 408 || code >= 500
        if (mounted.current) setFeedback(code === 409 ? 'developer.queryPlayground.presets.conflict' :
          code === 404 ? 'developer.queryPlayground.presets.deleted' : code === 422 ? 'developer.queryPlayground.presets.presetLimit' :
            reconcile ? 'developer.queryPlayground.presets.outcomeUnknown' : 'developer.queryPlayground.presets.saveFailed')
        if (reconcile) {
          try {
            // Keep the mutation lock until this authoritative refresh completes so an older response
            // cannot overwrite a later successful mutation.
            const latest = await client.queryPlayground()
            if (mounted.current) {
              setData(latest)
              if (after && confirmsPresetAction(action, data, latest)) {
                after(latest)
                setFeedback(undefined)
              }
            }
          } catch { /* Keep the last useful library state and the local working copy. */ }
        }
      } finally {
        writing.current = false
        if (mounted.current) setPendingMutation(undefined)
      }
    })()
    session.trackPresetWrite(operation)
    await operation
  }
  function enterName(action: NameAction) { setName(action.initial); setNameAction(action) }
  function save() {
    if (writing.current || !canWrite()) return
    if (!preset) { enterName({ action: 'createPreset', initial: copy.name }); return }
    if (!dirty || conflict) return
    const submitted = copy
    void mutation({ action: 'updatePreset', id: preset.id, version: copy.baseVersion, source: copy.querySource, variables: copy.variablesSource }, updated => {
      const saved = updated.presets.find(item => item.id === preset.id)
      if (!saved) return
      notifySavedQuery(saved.id)
      updateCopies(previous => {
        const latest = previous[active]
        if (!latest) return previous
        if (latest.querySource !== submitted.querySource || latest.variablesSource !== submitted.variablesSource)
          return { ...previous, [active]: { ...latest, baseVersion: saved.version, name: saved.name } }
        return Object.fromEntries(Object.entries(previous).filter(([id]) => id !== active))
      })
    })
  }
  function submitName() {
    const pending = nameAction
    if (!pending || !name.trim()) return
    const current = copy
    const payload = { action: pending.action, id: pending.id, version: pending.version, name,
      ...(pending.action === 'createPreset' ? { source: current.querySource, variables: current.variablesSource, groupId: null } : {}) }
    void mutation(payload, (updated, createdPresetId) => {
      setNameAction(undefined)
      if (pending.action === 'createPreset') {
        const created = updated.presets.find(item => item.id === createdPresetId)
        if (created) {
          notifySavedQuery(created.id)
          const prior = session.results.get(active)
          if (prior) { session.results.delete(active); session.results.set(created.id, prior) }
          updateCopies(previous => {
            const latest = previous[active]
            const changed = latest && (latest.querySource !== current.querySource || latest.variablesSource !== current.variablesSource)
            const next = { ...previous }
            if (active.startsWith('new:')) delete next[active]
            if (changed) next[created.id] = { ...latest, queryId: created.id, name: created.name, baseVersion: created.version }
            return next
          })
          if (activeRef.current === active) select(created.id)
        }
      } else if (pending.action === 'renamePreset') {
        updateCopies(previous => {
          const changed = updated.presets.find(item => item.id === pending.id)
          const local = pending.id ? previous[pending.id] : undefined
          return changed && local && local.baseVersion === pending.version
            ? { ...previous, [changed.id]: { ...local, name: changed.name, baseVersion: changed.version } } : previous
        })
      }
    })
  }
  async function remove(action: 'deletePreset' | 'deleteGroup', item: Preset | PresetGroup) {
    if (!await ask(t => ({ title: t(`developer.queryPlayground.presets.${action}`), description: t(action === 'deleteGroup' ? 'developer.queryPlayground.presets.ungroupOnDelete' : 'developer.queryPlayground.presets.deleteDescription'),
      confirmText: t('developer.queryPlayground.presets.delete'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    void mutation({ action, id: item.id, version: item.version })
  }
  async function discard(id = active) {
    if (!await ask(t => ({ title: t('developer.queryPlayground.discard'), description: t('developer.queryPlayground.discardDescription'), confirmText: t('developer.queryPlayground.discard'), confirmIcon: icons.action.discard, cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    drop(id)
    if (!data.presets.some(item => item.id === id)) {
      session.results.delete(id)
      for (const editor of ['query', 'variables'] as const) {
        session.histories.delete(`${id}:${editor}`)
        delete positions.current[`${id}:${editor}`]
      }
      if (id === active) select(freshId())
    } else if (id === active) setDraftEpoch(value => value + 1)
  }

  useHotkeys([
    { hotkey: runShortcut, callback: event => { if (!event.isComposing && event.keyCode !== 229 && !event.repeat && !nameAction && !showShortcuts && !(event.target instanceof Element && event.target.closest('[role=menu], [role=listbox], [role=alertdialog]'))) void run() } },
    { hotkey: saveShortcut, callback: event => { if (!event.isComposing && event.keyCode !== 229 && !event.repeat && !nameAction && !showShortcuts && !(event.target instanceof Element && event.target.closest('[role=menu], [role=listbox], [role=alertdialog]'))) save() } },
  ], { target, enabled: Boolean(target), ignoreInputs: false })

  const filter = search.trim().toLocaleLowerCase()
  const shown = (item: Preset) => !filter || item.name.toLocaleLowerCase().includes(filter) ||
    data.groups.find(group => group.id === item.groupId)?.name.toLocaleLowerCase().includes(filter)
  function presetRow(item: Preset) {
    const changeProperty = (action: string, extra: Record<string, unknown>) => {
      void mutation({ action, id: item.id, version: item.version, ...extra }, updated => {
        const changed = updated.presets.find(candidate => candidate.id === item.id)
        updateCopies(previous => {
          const local = previous[item.id]
          return changed && local?.baseVersion === item.version ? { ...previous, [item.id]: { ...local, baseVersion: changed.version, name: changed.name } } : previous
        })
      })
    }
    const actionsLabel = t('developer.queryPlayground.presets.actionsFor', { name: item.name })
    return <li key={item.id} className="flex min-w-0 items-center gap-1">
      <ContextActions actions={busy ? [] : [{ label: t('developer.queryPlayground.presets.delete'), icon: icons.action.delete, danger: true, run: () => void remove('deletePreset', item) }]}>
        <Button variant="ghost" size="sm" aria-pressed={active === item.id} title={item.name}
          className={clx(libraryRow, 'flex-1')} onClick={() => { if (active !== item.id) select(item.id) }}><span className="truncate">{item.name}</span></Button>
      </ContextActions>
      <DropdownMenu>
        <Tooltip content={actionsLabel}><DropdownMenu.Trigger asChild><IconButton disabled={busy} size="icon-sm" variant="ghost" aria-label={actionsLabel}><icons.control.menu aria-hidden /></IconButton></DropdownMenu.Trigger></Tooltip>
        <DropdownMenu.Content className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
          <DropdownMenu.Item onSelect={() => enterName({ action: 'renamePreset', id: item.id, version: item.version, initial: item.name })}><icons.action.edit aria-hidden />{t('developer.queryPlayground.presets.rename')}</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => enterName({ action: 'duplicatePreset', id: item.id, version: item.version, initial: item.name })}><icons.action.duplicate aria-hidden />{t('developer.queryPlayground.presets.duplicate')}</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => changeProperty('favoritePreset', { isFavorite: !item.isFavorite })}>{item.isFavorite ? <icons.action.starred aria-hidden /> : <icons.action.favorite aria-hidden />}{t(item.isFavorite ? 'developer.queryPlayground.presets.unfavorite' : 'developer.queryPlayground.presets.favorite')}</DropdownMenu.Item>
          {(data.groups.length > 0 || item.groupId) && <DropdownMenu.SubMenu>
            <DropdownMenu.SubMenuTrigger><icons.action.move aria-hidden />{t('developer.queryPlayground.presets.move')}</DropdownMenu.SubMenuTrigger>
            <DropdownMenu.SubMenuContent className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
              {item.groupId && <DropdownMenu.Item onSelect={() => changeProperty('movePreset', { groupId: null })}><icons.action.unlink aria-hidden />{t('developer.queryPlayground.presets.ungrouped')}</DropdownMenu.Item>}
              {data.groups.filter(group => group.id !== item.groupId).map(group => <DropdownMenu.Item key={group.id} onSelect={() => changeProperty('movePreset', { groupId: group.id })}><icons.content.folder aria-hidden />{group.name}</DropdownMenu.Item>)}
            </DropdownMenu.SubMenuContent>
          </DropdownMenu.SubMenu>}
          <DropdownMenu.Separator />
          <DropdownMenu.Item variant="destructive" onSelect={() => void remove('deletePreset', item)}><icons.action.delete aria-hidden />{t('developer.queryPlayground.presets.delete')}</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu>
    </li>
  }
  async function copySource(value: string) {
    try { await navigator.clipboard.writeText(value); setFeedback('developer.queryPlayground.copied') } catch { setFeedback('developer.queryPlayground.copyFailed') }
  }
  const shortcutEntries = [
    { id: 'query-playground-run', label: t('developer.queryPlayground.execution.run'), shortcut: runShortcut, run: () => undefined },
    { id: 'query-playground-save', label: t('developer.queryPlayground.presets.save'), shortcut: saveShortcut, run: () => undefined },
  ] as const
  const diagnosticFor = (editor: 'query' | 'variables') => diagnostic?.editor === editor
    ? { position: diagnostic.position, message: t(`developer.queryPlayground.diagnostic.${diagnostic.code}`) } : undefined
  const formatLabel = t('developer.queryPlayground.format')
  const sidebarLabel = t(layout.sidebarOpen ? 'developer.queryPlayground.layout.hideSidebar' : 'developer.queryPlayground.layout.showSidebar')
  const drafts = Object.entries(copies).filter(([id, value]) => (id.startsWith('new:') || !data.presets.some(item => item.id === id)) &&
    (!filter || value.name.toLocaleLowerCase().includes(filter)))
  const matchingPresets = data.presets.filter(shown)
  const favorites = matchingPresets.filter(item => item.isFavorite)
  const ungrouped = matchingPresets.filter(item => item.groupId === null)
  const groups = data.groups.filter(group => !filter || group.name.toLocaleLowerCase().includes(filter) || matchingPresets.some(item => item.groupId === group.id))
  const executionState = status === 'idle' && completed ? 'done' : status
  const executionLabel = executionState === 'done' && completed && completed.status >= 400 ? 'failed' : executionState
  const previous = Boolean(completed && (status === 'running' || status === 'failed' || status === 'cancelled' || outdated))
  const statusMessage = feedback ? t(feedback) : diagnostic ? t(`developer.queryPlayground.diagnostic.${diagnostic.code}`) : validation ? t(validation) : undefined
  const emptyLabel = status === 'running' ? t('developer.queryPlayground.execution.running') :
    status === 'cancelled' ? t('developer.queryPlayground.execution.cancelled') :
    status === 'failed' ? t('developer.queryPlayground.execution.failed') : t('developer.queryPlayground.execution.noResult')
  const httpStatus = completed ? [completed.status, completed.statusText].filter(Boolean).join(' ') : undefined
  const metrics = completed ? {
    duration: new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'millisecond', maximumFractionDigits: 0 }).format(completed.durationMs),
    size: formatFileSize(completed.sizeBytes, i18n.language),
  } : undefined
  const formatAction = (kind: 'query' | 'variables') => <Tooltip content={formatLabel}>
    <IconButton type="button" size="icon-sm" variant="ghost" aria-label={formatLabel} onClick={() => format(kind)}><icons.content.json aria-hidden /></IconButton>
  </Tooltip>

  return <>
    <FocusModal.Header>
      <FocusModal.Title asChild><Heading level="h2">{t('developer.queryPlayground.title')}</Heading></FocusModal.Title>
      <FocusModal.Description className="sr-only">{t('developer.queryPlayground.description')}</FocusModal.Description>
    </FocusModal.Header>
    <FocusModal.Body scrollArea={false} className="relative min-h-0 overflow-hidden">
      <div ref={workspaceTarget} data-query-workspace className="flex h-full min-h-0 min-w-0 flex-col [&[data-query-resizing]]:select-none">
        <div className="flex min-h-11 min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border bg-background px-4 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Tooltip content={sidebarLabel}>
              <IconButton type="button" size="icon-sm" className={layout.sidebarOpen ? 'shrink-0 bg-foreground/5 text-foreground' : 'shrink-0'} variant="ghost"
                aria-label={sidebarLabel} aria-expanded={layout.sidebarOpen} aria-controls={sidebarId}
                onClick={() => setLayout(value => ({ ...value, sidebarOpen: !value.sidebarOpen }))}><icons.control.sidebar aria-hidden /></IconButton>
            </Tooltip>
            <Text weight="plus" className="min-w-0 truncate" title={preset?.name ?? copy.name}>{preset?.name ?? copy.name}</Text>
            <Text size="xsmall" className="shrink-0 text-muted-foreground">{t(dirty ? 'developer.queryPlayground.presets.unsaved' : 'developer.queryPlayground.presets.saved')}</Text>
            <DropdownMenu>
              <Tooltip content={t('developer.queryPlayground.presets.presetActions')}><DropdownMenu.Trigger asChild><IconButton type="button" size="icon-sm" className="shrink-0" variant="ghost"
                aria-label={t('developer.queryPlayground.presets.presetActions')}><icons.control.menu aria-hidden /></IconButton></DropdownMenu.Trigger></Tooltip>
              <DropdownMenu.Content className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
                {!layout.sidebarOpen && <DropdownMenu.Item onSelect={() => start()}><icons.action.create aria-hidden />{t('developer.queryPlayground.newQuery')}</DropdownMenu.Item>}
                <DropdownMenu.Item disabled={busy} onSelect={() => enterName({ action: 'createPreset', initial: preset?.name ?? copy.name })}><icons.action.save aria-hidden />{t('developer.queryPlayground.presets.saveAs')}</DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => void copySource(copy.querySource)}><icons.action.copy aria-hidden />{t('developer.queryPlayground.copyQuery')}</DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => void copySource(copy.variablesSource)}><icons.action.copy aria-hidden />{t('developer.queryPlayground.copyVariables')}</DropdownMenu.Item>
                {dirty && <DropdownMenu.Item variant="destructive" onSelect={() => void discard()}>{conflict && preset ? <icons.action.refresh aria-hidden /> : <icons.action.discard aria-hidden />}{t(conflict && preset ? 'developer.queryPlayground.presets.loadLatest' : 'developer.queryPlayground.discard')}</DropdownMenu.Item>}
              </DropdownMenu.Content>
            </DropdownMenu>
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-2">
            <DropdownMenu>
              <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="ghost" disabled={!starters.length}>
                {t('developer.queryPlayground.examples')}<icons.control.caretDown aria-hidden />
              </Button></DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">{(['basic', 'refine', 'pagination', 'composition'] as const).map(group => {
                const items = starters.filter(item => item.group === group)
                if (!items.length) return null
                return <DropdownMenu.Group key={group}>
                  <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t(`developer.queryPlayground.exampleGroup.${group}`)}</DropdownMenu.Label>
                  {items.map(item => <DropdownMenu.Item key={item.name} onSelect={() => start(item.source, item.variables)}><icons.navigation.query aria-hidden />{t(`developer.queryPlayground.example.${item.name}`)}</DropdownMenu.Item>)}
                </DropdownMenu.Group>
              })}</DropdownMenu.Content>
            </DropdownMenu>
            <Tooltip content={t('productivity.shortcuts')}>
              <IconButton ref={shortcutButton} type="button" size="icon-sm" variant="ghost" aria-label={t('productivity.shortcuts')}
                aria-haspopup="dialog" onClick={() => setShowShortcuts(true)}><icons.navigation.shortcuts aria-hidden /></IconButton>
            </Tooltip>
            {showShortcuts && <ShortcutsDialog open entries={shortcutEntries} onClose={() => setShowShortcuts(false)} restoreFocus={() => shortcutButton.current ?? undefined} />}
          </div>
        </div>
        {nameAction && <form className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-popover px-4 py-2" onSubmit={event => { event.preventDefault(); submitName() }}>
          <label className="text-sm" htmlFor={sidebarId + '-name'}>{t(`developer.queryPlayground.presets.${nameAction.action}`)}</label>
          <Input id={sidebarId + '-name'} autoFocus maxLength={100} value={name} onChange={event => setName(event.target.value)} />
          <Button size="sm" type="submit" loading={busy && pendingMutation === nameAction.action} disabled={busy || !name.trim()}><icons.control.selected aria-hidden />{t('common.actions.apply')}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setNameAction(undefined)}>{t('common.actions.cancel')}</Button>
        </form>}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain lg:flex-row lg:overflow-visible"
          style={{ '--query-sidebar-width': layout.sidebarWidth + 'px' } as CSSProperties}>
          {layout.sidebarOpen ? <>
            <aside id={sidebarId} className="flex h-56 w-full shrink-0 flex-col border-b border-border bg-sidebar/60 lg:h-full lg:w-[clamp(176px,var(--query-sidebar-width),min(384px,34%))] lg:border-b-0"
              aria-label={t('developer.queryPlayground.presets.savedQueries')}>
              <div className="shrink-0 space-y-2 px-3 pt-2 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Heading level="h3" className="min-w-0 truncate text-sm">{t('developer.queryPlayground.presets.savedQueries')}</Heading>
                  <DropdownMenu>
                    <Tooltip content={t('developer.queryPlayground.presets.createActions')}><DropdownMenu.Trigger asChild><IconButton type="button" size="icon-sm" variant="ghost" aria-label={t('developer.queryPlayground.presets.createActions')}><icons.action.create aria-hidden /></IconButton></DropdownMenu.Trigger></Tooltip>
                    <DropdownMenu.Content align="end" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
                      <DropdownMenu.Item onSelect={() => start()}><icons.action.create aria-hidden />{t('developer.queryPlayground.newQuery')}</DropdownMenu.Item>
                      <DropdownMenu.Item disabled={busy} onSelect={() => enterName({ action: 'createGroup', initial: '' })}><icons.action.folderCreate aria-hidden />{t('developer.queryPlayground.presets.createGroup')}</DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu>
                </div>
                <SearchInput aria-label={t('developer.queryPlayground.presets.filterPresets')} value={search}
                  onChange={event => { setSearch(event.target.value); setCollapsedMatches([]) }} />
              </div>
              <ScrollArea className="flex-1" contentClassName="min-w-0 space-y-4 px-3 pt-1 pb-3"
                viewportProps={{ ref: sidebar, className: 'overscroll-contain',
                  onScroll: event => { restoredSidebar.current = event.currentTarget.scrollTop; persist() } }}>
                {drafts.length > 0 && <section>
                  <Text as="h4" weight="plus" size="xsmall" className={libraryHeading}>{t('developer.queryPlayground.presets.drafts')}</Text>
                  <ul>{drafts.map(([id, value]) => <li key={id}>
                    <ContextActions actions={[{ label: t('developer.queryPlayground.discard'), icon: icons.action.discard, danger: true, run: () => void discard(id) }]}>
                      <Button type="button" size="sm" variant="ghost" aria-pressed={id === active}
                        title={value.name} className={clx(libraryRow, 'w-full')} onClick={() => { if (id !== active) select(id) }}><span className="truncate">{value.name}</span></Button>
                    </ContextActions>
                  </li>)}</ul>
                </section>}
                {favorites.length > 0 && <section>
                  <Text as="h4" weight="plus" size="xsmall" className={libraryHeading}>{t('developer.queryPlayground.presets.favorites')}</Text>
                  <ul>{favorites.map(presetRow)}</ul>
                </section>}
                {groups.length > 0 && <section>
                  <Text as="h4" weight="plus" size="xsmall" className={libraryHeading}>{t('developer.queryPlayground.presets.groups')}</Text>
                  {groups.map(group => {
                    const expanded = filter ? !collapsedMatches.includes(group.id) : Boolean(layout.expandedGroups?.includes(group.id))
                    const groupPresets = matchingPresets.filter(item => item.groupId === group.id)
                    return <section key={group.id}>
                      <div className="flex items-center gap-1">
                        <ContextActions actions={busy ? [] : [{ label: t('developer.queryPlayground.presets.deleteGroup'), icon: icons.action.delete, danger: true, run: () => void remove('deleteGroup', group) }]}>
                          <Button type="button" size="sm" variant="ghost" title={group.name} aria-expanded={expanded}
                            className={clx(libraryRow, 'flex-1')} onClick={() => {
                              if (filter) setCollapsedMatches(value => expanded ? [...value, group.id] : value.filter(id => id !== group.id))
                              else setLayout(value => ({ ...value, expandedGroups: expanded ? (value.expandedGroups ?? []).filter(id => id !== group.id) : [...(value.expandedGroups ?? []), group.id] }))
                            }}><icons.control.caretDown aria-hidden className={clx('shrink-0 text-muted-foreground', !expanded && '-rotate-90')} /><icons.content.folderOutline aria-hidden className="shrink-0 text-muted-foreground" /><span className="truncate">{group.name}</span></Button>
                        </ContextActions>
                        <DropdownMenu>
                          <Tooltip content={t('developer.queryPlayground.presets.groupActions')}><DropdownMenu.Trigger asChild><IconButton type="button" size="icon-sm" disabled={busy} variant="ghost"
                            aria-label={t('developer.queryPlayground.presets.groupActions')}><icons.control.menu aria-hidden /></IconButton></DropdownMenu.Trigger></Tooltip>
                          <DropdownMenu.Content className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
                            <DropdownMenu.Item onSelect={() => enterName({ action: 'renameGroup', id: group.id, version: group.version, initial: group.name })}><icons.action.edit aria-hidden />{t('developer.queryPlayground.presets.rename')}</DropdownMenu.Item>
                            <DropdownMenu.Item variant="destructive" onSelect={() => void remove('deleteGroup', group)}><icons.action.delete aria-hidden />{t('developer.queryPlayground.presets.deleteGroup')}</DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu>
                      </div>
                      {expanded && (groupPresets.length ? <ul className="ms-3 border-s border-border ps-1">{groupPresets.map(presetRow)}</ul> :
                        <Text size="xsmall" className="px-5 py-1 text-muted-foreground">{t('developer.queryPlayground.presets.emptyGroup')}</Text>)}
                    </section>
                  })}
                </section>}
                {ungrouped.length > 0 && <section>
                  <Text as="h4" weight="plus" size="xsmall" className={libraryHeading}>{t('developer.queryPlayground.presets.ungrouped')}</Text>
                  <ul>{ungrouped.map(presetRow)}</ul>
                </section>}
                {!drafts.length && !matchingPresets.length && !groups.length && <Text size="small" className="px-2 py-3 text-muted-foreground">
                  {t(filter ? 'developer.queryPlayground.presets.noMatches' : 'developer.queryPlayground.presets.empty')}
                </Text>}
              </ScrollArea>
            </aside>
            <WorkspaceSeparator dimension="sidebarWidth" value={layout.sidebarWidth} label={t('developer.queryPlayground.layout.resizeSidebar')}
              controls={sidebarId} onChange={sidebarWidth => setLayout(value => ({ ...value, sidebarWidth }))} />
          </> : <span id={sidebarId} hidden />}
          <div className="flex min-w-0 shrink-0 flex-col lg:min-h-0 lg:flex-1 lg:flex-row"
            style={{ '--query-editor-width': layout.editorWidth + '%' } as CSSProperties}>
            <div id={queryPaneId} className="flex h-[min(34rem,65dvh)] min-h-72 min-w-0 shrink-0 flex-col lg:h-full lg:min-h-0 lg:w-[clamp(240px,var(--query-editor-width),calc(100%_-_241px))]"
              style={{ '--query-variables-height': layout.variablesHeight + 'px' } as CSSProperties}>
              <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t('developer.queryPlayground.query')}>
                <header className={queryPanelHeader}>
                  <Text weight="plus" size="small">{t('developer.queryPlayground.query')}</Text>
                  <div className="flex items-center gap-1">
                    <WordWrap wrapped={layout.queryWrap} onChange={queryWrap => setLayout(value => ({ ...value, queryWrap }))} />
                    {formatAction('query')}
                    <Tooltip content={t('developer.queryPlayground.copyQuery')}><IconButton type="button" size="icon-sm" variant="ghost"
                      aria-label={t('developer.queryPlayground.copyQuery')} onClick={() => void copySource(copy.querySource)}><icons.action.copy aria-hidden /></IconButton></Tooltip>
                  </div>
                </header>
                <div className="min-h-0 flex-1">
                  <QueryEditor key={active + ':' + draftEpoch + ':query'} source={copy.querySource} label={t('developer.queryPlayground.query')} schema={data.schema} variables={copy.variablesSource}
                    maxBytes={SOURCE_BYTES} history={session.histories.get(active + ':query')} saveHistory={state => session.saveHistory(active + ':query', state)}
                    position={positions.current[active + ':query']} change={(source, position) => edit('query', source, position)} diagnostic={diagnosticFor('query')}
                    wrapped={layout.queryWrap} tooltipParent={tooltipParent} />
                </div>
              </section>
              {layout.variablesOpen && <WorkspaceSeparator dimension="variablesHeight" value={layout.variablesHeight}
                label={t('developer.queryPlayground.variablesHeight')} controls={variablesPaneId}
                onChange={variablesHeight => setLayout(value => ({ ...value, variablesHeight }))} />}
              <Collapsible render={<section />} id={variablesPaneId} open={layout.variablesOpen}
                onOpenChange={variablesOpen => setLayout(value => ({ ...value, variablesOpen }))}
                className={clx('flex min-h-0 min-w-0 shrink-0 flex-col', layout.variablesOpen ?
                'h-[clamp(80px,var(--query-variables-height),min(420px,55%))]' : 'border-t border-border')}>
                <header className={clx(queryPanelHeader, !layout.variablesOpen && 'min-h-9 border-b-0 py-1')}>
                  <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />} className="-ms-2 gap-2 px-2">
                    <icons.control.caretDown aria-hidden className={clx('text-muted-foreground', !layout.variablesOpen && '-rotate-90 rtl:rotate-90')} />{t('developer.queryPlayground.variables')}
                  </CollapsibleTrigger>
                  {layout.variablesOpen && <div className="flex items-center gap-1">
                    <WordWrap wrapped={layout.variablesWrap} onChange={variablesWrap => setLayout(value => ({ ...value, variablesWrap }))} />
                    {formatAction('variables')}
                  </div>}
                </header>
                <CollapsibleContent keepMounted className="min-h-0 flex-1">
                  <QueryEditor key={active + ':' + draftEpoch + ':variables'} source={copy.variablesSource} label={t('developer.queryPlayground.variables')} variables=""
                    maxBytes={VARIABLES_BYTES} history={session.histories.get(active + ':variables')} saveHistory={state => session.saveHistory(active + ':variables', state)}
                    position={positions.current[active + ':variables']} change={(source, position) => edit('variables', source, position)} diagnostic={diagnosticFor('variables')}
                    wrapped={layout.variablesWrap} visible={layout.variablesOpen} tooltipParent={tooltipParent} />
                </CollapsibleContent>
              </Collapsible>
            </div>
            <WorkspaceSeparator dimension="editorWidth" value={layout.editorWidth} label={t('developer.queryPlayground.editorWidth')}
              controls={queryPaneId} onChange={editorWidth => setLayout(value => ({ ...value, editorWidth }))} />
            <div className="h-[min(34rem,65dvh)] min-h-72 min-w-0 shrink-0 border-t border-border lg:h-full lg:min-h-0 lg:flex-1 lg:border-t-0">
              <QueryResult key={completed?.id ?? active} {...(completed ? { execution: completed } : {})} emptyLabel={emptyLabel}
                wrapped={layout.responseWrap} onWrap={responseWrap => setLayout(value => ({ ...value, responseWrap }))} />
            </div>
          </div>
        </div>
      </div>
      <div ref={tooltipParent} className="pointer-events-none absolute inset-0 z-30
        [&_.cm-tooltip]:pointer-events-auto [&_.cm-tooltip]:rounded-md [&_.cm-tooltip]:border [&_.cm-tooltip]:border-border [&_.cm-tooltip]:bg-background [&_.cm-tooltip]:font-['Roboto_Mono',monospace] [&_.cm-tooltip]:text-foreground [&_.cm-tooltip]:shadow-md
        [&_.cm-tooltip-arrow:before]:border-t-border [&_.cm-tooltip-arrow:before]:border-b-border [&_.cm-tooltip-arrow:after]:border-t-background [&_.cm-tooltip-arrow:after]:border-b-background
        [&_.cm-tooltip-autocomplete>ul]:p-1 [&_.cm-tooltip-autocomplete>ul>li]:rounded-sm [&_.cm-tooltip-autocomplete>ul>li]:px-1.5 [&_.cm-tooltip-autocomplete>ul>li]:py-0.5
        [&_.cm-tooltip-autocomplete>ul>li[aria-selected]]:bg-accent [&_.cm-tooltip-autocomplete>ul>li[aria-selected]]:text-foreground [&_.cm-completionMatchedText]:text-link" />
    </FocusModal.Body>
    <FocusModal.Footer className="shrink-0 flex-wrap gap-y-2 px-4 py-2.5">
      <div className="me-auto min-w-0 flex-1 space-y-0.5" role="status">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
          <StatusBadge color={executionLabel === 'done' ? 'green' : executionLabel === 'failed' ? 'red' : executionLabel === 'running' ? 'blue' : 'grey'}>
            {executionState === 'done' && completed ? httpStatus : t(executionStatusMessages[executionLabel])}
          </StatusBadge>
          {previous && <Text size="xsmall" weight="plus" className="text-muted-foreground">{t('developer.queryPlayground.execution.previousResult')}</Text>}
          {metrics && <Text size="xsmall" className="text-muted-foreground">{executionState === 'done'
            ? `${metrics.duration} · ${metrics.size}`
            : t('developer.queryPlayground.execution.metadata', { status: httpStatus, ...metrics })}</Text>}
        </div>
        {statusMessage && <Text size="xsmall" className={feedback ? 'text-foreground' : 'text-muted-foreground'}>{statusMessage}</Text>}
        {conflict && <Text size="xsmall" className="text-destructive">{t(preset ? 'developer.queryPlayground.presets.conflict' : 'developer.queryPlayground.presets.deleted')}</Text>}
        {storageFailed && <Text size="xsmall" className="text-destructive">{t('developer.queryPlayground.recoveryFailed')}</Text>}
      </div>
      <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
        <Button type="button" size="sm" variant="secondary" loading={pendingMutation === 'updatePreset'}
          disabled={busy || Boolean(preset && conflict) || !dirty} onClick={save}><icons.action.save aria-hidden />{t('developer.queryPlayground.presets.save')}</Button>
        <Button type="button" size="sm" variant="secondary" className={status === 'running' ? undefined : 'invisible'}
          disabled={status !== 'running'} onClick={cancel}><icons.control.close aria-hidden />{t('developer.queryPlayground.execution.cancelQuery')}</Button>
        <Button type="button" size="sm" loading={status === 'running'} onClick={() => void run()}>
          <icons.action.run data-icon="inline-start" aria-hidden="true" />
          {t('developer.queryPlayground.execution.run')}
          <Shortcut shortcut={runShortcut} className="ms-1 hidden shrink-0 items-center gap-0.5 sm:inline-flex [&_kbd]:h-4 [&_kbd]:min-w-4 [&_kbd]:border [&_kbd]:border-current/30 [&_kbd]:bg-transparent [&_kbd]:text-primary-foreground" />
        </Button>
      </div>
    </FocusModal.Footer>
  </>
}
