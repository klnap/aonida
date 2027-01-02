import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowPath, ArrowUpRightOnBox, ArrowsPointingOut, ComputerDesktop, DocumentText, ExclamationCircle, Eye, Globe,
  History, Link, LockClosedSolid, PencilSquare, Phone, Tablet, Users, Window,
} from '../../icons.js'
import { FocusModal } from './ui/focus-modal.js'
import { Icon } from './ui/icon.js'
import { Button, IconButton } from './ui/button.js'
import { Input } from './ui/input.js'
import { Select } from './ui/select.js'
import { Tabs } from './ui/tabs.js'

export type PresentationPerspective = 'draft' | 'published' | { release: string } | { at: string }

export type PresentationMessage =
  | { type: 'ready'; missingParameter?: boolean; models?: string[]; locales?: string[] }
  | { type: 'navigate'; url: string; model?: string; params?: Record<string, string> }
  | { type: 'document-changed'; model: string; documentId: string }
  | { type: 'perspective-changed'; perspective: unknown }
  | { type: 'focus-field'; model: string; documentId: string; field: string }
  | { type: 'viewport'; width: number }

export function isPresentationMessage(value: unknown): value is PresentationMessage {
  if (!value || typeof value !== 'object' || !('type' in value)) return false
  const message = value as Record<string, unknown>
  switch (message.type) {
    case 'ready': return [message.models, message.locales].every(list =>
      list === undefined || Array.isArray(list) && list.every(item => typeof item === 'string'))
    case 'navigate': return typeof message.url === 'string' && (message.model === undefined || typeof message.model === 'string') &&
      (message.params === undefined || !!message.params && typeof message.params === 'object' && !Array.isArray(message.params) &&
        Object.values(message.params).every(item => typeof item === 'string'))
    case 'document-changed': return typeof message.model === 'string' && typeof message.documentId === 'string'
    case 'perspective-changed': return 'perspective' in message
    case 'focus-field': return typeof message.model === 'string' && typeof message.documentId === 'string' && typeof message.field === 'string'
    case 'viewport': return typeof message.width === 'number' && Number.isFinite(message.width)
    default: return false
  }
}

export function verifiedPresentationMessage(event: Pick<MessageEvent, 'origin' | 'source' | 'data'>, frameWindow: Window | null, expectedOrigin: string): PresentationMessage | null {
  if (!frameWindow || event.origin !== expectedOrigin || event.source !== frameWindow || !isPresentationMessage(event.data)) return null
  return event.data
}

export type PresentationShare = { jti: string; model: string; documentId: string; locale: string; exp: number; uses: number; limit: number }
export function isPresentationShare(value: unknown): value is PresentationShare {
  if (!value || typeof value !== 'object') return false
  const share = value as Record<string, unknown>
  return typeof share.jti === 'string' && typeof share.model === 'string' && typeof share.documentId === 'string' &&
    typeof share.locale === 'string' && typeof share.exp === 'number' && typeof share.uses === 'number' && typeof share.limit === 'number'
}

export function Presentation({ endpoint, token, panel, participants, locked, breakpoints = [1440, 768, 390], model, documentId, revision, onMessage, onIssueToken, onListShares, onRevokeShare, onOpenChange, renderInspectorField, fields = [], renderInspectorHistory, renderInspectorConflicts, publishAction }: {
  panel?: { locales: readonly string[]; models: readonly { id: string; presentation?: boolean }[] } | undefined
  participants?: readonly { id: string; name: string }[]
  locked?: boolean
  endpoint: string
  token?: string
  model?: string
  documentId?: string
  revision?: number
  breakpoints?: readonly number[] | undefined
  onMessage?: (message: PresentationMessage) => void
  onIssueToken?: (perspective: PresentationPerspective, surface: 'live' | 'published' | 'share', options?: { password?: string; useLimit?: number }) => Promise<string>
  onListShares?: () => Promise<readonly PresentationShare[]>
  onRevokeShare?: (jti: string) => Promise<void>
  onOpenChange?: (open: boolean) => void
  renderInspectorField?: (fieldPath: string, release: string | undefined, refresh: () => void) => ReactNode
  fields?: readonly { path: string; label: string }[]
  renderInspectorHistory?: ReactNode
  renderInspectorConflicts?: (close: () => void) => ReactNode
  publishAction?: ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const frame = useRef<HTMLIFrameElement>(null)
  const bootstrapForm = useRef<HTMLFormElement>(null)
  const submittedToken = useRef<string | undefined>(undefined)
  const [expanded, setExpanded] = useState(false)
  const [open, setOpen] = useState(false)
  const [activeToken, setActiveToken] = useState(token)
  const [width, setWidth] = useState<number | 'full'>('full')
  const [mode, setMode] = useState('edit')
  const [perspective, setPerspective] = useState<'draft' | 'published' | 'release' | 'time'>('draft')
  const [releaseId, setReleaseId] = useState('')
  const [writeRelease, setWriteRelease] = useState(false)
  const [simulationTime, setSimulationTime] = useState('')
  const [tab, setTab] = useState('fields')
  const [currentUrl, setCurrentUrl] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const [issueFailed, setIssueFailed] = useState(false)
  const sessionKey = model ? 'aonida.presentation.session' : 'aonida.presentation.site'
  const restoredSession = useRef(false)
  const [sharePassword, setSharePassword] = useState('')
  const [shareUseLimit, setShareUseLimit] = useState('')
  const [shareUrl, setShareUrl] = useState('')
  const [shares, setShares] = useState<readonly PresentationShare[]>([])
  const [selectedField, setSelectedField] = useState<string>()
  const [shareBusy, setShareBusy] = useState(false)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('aonida.presentation.view')
      if (saved) { const state = JSON.parse(saved) as { width?: number | 'full'; mode?: string; tab?: string }
        if (state.width === 'full' || typeof state.width === 'number') setWidth(state.width)
        if (state.mode === 'edit' || state.mode === 'preview') setMode(state.mode)
        if (state.tab === 'fields' || state.tab === 'history' || state.tab === 'conflicts') setTab(state.tab)
      }
    } catch { /* Invalid local preference is ignored. */ }
  }, [])
  useEffect(() => {
    try { localStorage.setItem('aonida.presentation.view', JSON.stringify({ width, mode, tab })) } catch { /* Storage is optional. */ }
  }, [width, mode, tab])
  useEffect(() => {
    if (restoredSession.current) return
    restoredSession.current = true
    try {
      const saved = localStorage.getItem(sessionKey)
      if (!saved) return
      const state = JSON.parse(saved) as { active?: boolean; perspective?: 'draft' | 'published' | 'release' | 'time'; releaseId?: string; simulationTime?: string }
      if (!state.active) return
      if (model) {
        const field = sessionStorage.getItem('aonida.presentation.field')
        if (field) { setSelectedField(field); setTab('fields'); sessionStorage.removeItem('aonida.presentation.field') }
      }
      const next = state.perspective ?? 'draft'
      setPerspective(next)
      setWriteRelease(next === 'release')
      if (state.releaseId) setReleaseId(state.releaseId)
      if (state.simulationTime) setSimulationTime(state.simulationTime)
      setOpen(true)
      onOpenChange?.(true)
      const readPerspective: PresentationPerspective = next === 'release' ? { release: state.releaseId ?? '' }
        : next === 'time' ? { at: state.simulationTime ? new Date(state.simulationTime).toISOString() : '' } : next
      if (onIssueToken) void onIssueToken(readPerspective, next === 'published' ? 'published' : 'live').then(setActiveToken).catch(() => setIssueFailed(true))
    } catch { localStorage.removeItem(sessionKey) }
  }, [])
  const origin = useMemo(() => new URL(endpoint, window.location.href).origin, [endpoint])

  useEffect(() => {
    if (!open || !activeToken || submittedToken.current === activeToken) return
    let frameId = 0
    let attempts = 0
    const submitWhenMounted = () => {
      const form = bootstrapForm.current
      if (form) {
        submittedToken.current = activeToken
        form.requestSubmit()
        return
      }
      if (++attempts < 30) frameId = requestAnimationFrame(submitWhenMounted)
    }
    frameId = requestAnimationFrame(submitWhenMounted)
    return () => cancelAnimationFrame(frameId)
  }, [open, activeToken])

  useEffect(() => {
    if (!open) return
    frame.current?.contentWindow?.postMessage({ type: 'viewport', width: width === 'full' ? frame.current.clientWidth : width }, origin)
    frame.current?.contentWindow?.postMessage({ type: 'perspective-changed', perspective: resolvedPerspective(), mode }, origin)
  }, [open, width, perspective, mode, origin, currentUrl])

  useEffect(() => {
    if (!open || model) return
    const close = () => setOpen(false)
    window.addEventListener('aonida:open-presentation-document', close)
    return () => window.removeEventListener('aonida:open-presentation-document', close)
  }, [open, model])

  const previousRevision = useRef(revision)
  useEffect(() => {
    if (!open || revision === undefined || previousRevision.current === revision || !model || !documentId) return
    previousRevision.current = revision
    frame.current?.contentWindow?.postMessage({ type: 'document-changed', model, documentId }, origin)
  }, [open, revision, model, documentId, origin])

  useEffect(() => {
    if (!open) return
    const listener = (event: MessageEvent<unknown>) => {
      const message = verifiedPresentationMessage(event, frame.current?.contentWindow ?? null, origin)
      if (!message) return
      if (message.type === 'ready') {
        if (panel && message.models) setWarnings([
          ...(message.missingParameter ? [t('developer.presentation.missingParameter')] : []),
          ...(model && !message.models.includes(model) ? [t('developer.presentation.missingRoute', { model })] : []),
          ...panel.models.filter(item => !item.presentation && message.models?.includes(item.id))
            .map(item => t('developer.presentation.disabledRoute', { model: item.id })),
          ...(message.locales ?? []).filter(locale => !panel.locales.includes(locale))
            .map(locale => t('developer.presentation.unknownLocale', { locale })),
        ])
      }
      if (message.type === 'navigate') {
        try { const next = new URL(message.url, origin); if (next.origin !== origin || next.username || next.password) return; setCurrentUrl(next.href) } catch { return }
      }
      if (message.type === 'focus-field' && mode === 'edit') {
        if (message.model !== model || message.documentId !== documentId) {
          onMessage?.(message)
          if (!model && !localStorage.getItem(sessionKey)) setOpen(false)
          return
        }
        setTab('fields')
        setSelectedField(message.field)
      }
      if (message.type !== 'focus-field' || mode === 'edit') onMessage?.(message)
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [open, origin, onMessage, mode, model, documentId, panel, t])

  function resolvedPerspective(): PresentationPerspective {
    if (perspective === 'release') return { release: releaseId }
    if (perspective === 'time') return { at: simulationTime ? new Date(simulationTime).toISOString() : '' }
    return perspective
  }

  async function show() {
    try {
      if (onIssueToken) setActiveToken(await onIssueToken(resolvedPerspective(), perspective === 'published' ? 'published' : 'live'))
      setIssueFailed(false)
      setOpen(true)
      onOpenChange?.(true)
      localStorage.setItem(sessionKey, JSON.stringify({ active: true, perspective, releaseId, simulationTime }))
    } catch { setIssueFailed(true) }
  }

  async function changePerspective(value: string) {
    if (value !== 'draft' && value !== 'published' && value !== 'release' && value !== 'time') return
    if (perspective === 'time' && simulationTime) localStorage.setItem('aonida.presentation.publishTime', simulationTime)
    if (value === 'time' && !simulationTime) setSimulationTime(localStorage.getItem('aonida.presentation.publishTime') ?? '')
    setPerspective(value)
    setWriteRelease(value === 'release')
    localStorage.setItem(sessionKey, JSON.stringify({ active: true, perspective: value, releaseId, simulationTime }))
    if (value === 'release' || value === 'time') return
    try { if (onIssueToken) setActiveToken(await onIssueToken(value, value === 'published' ? 'published' : 'live')); setIssueFailed(false) } catch { setIssueFailed(true) }
  }

  async function applyPerspective() {
    const resolved = resolvedPerspective()
    if ((typeof resolved === 'object' && 'release' in resolved && !resolved.release) || (typeof resolved === 'object' && 'at' in resolved && !resolved.at)) return
    localStorage.setItem(sessionKey, JSON.stringify({ active: true, perspective, releaseId, simulationTime }))
    try { if (onIssueToken) setActiveToken(await onIssueToken(resolved, 'live')); setIssueFailed(false) } catch { setIssueFailed(true) }
  }

  async function refreshPreview() {
    try {
      if (!onIssueToken) return
      setActiveToken(await onIssueToken(resolvedPerspective(), perspective === 'published' ? 'published' : 'live'))
      setIssueFailed(false)
    } catch { setIssueFailed(true) }
  }

  async function openPublished() {
    try {
      if (!onIssueToken) return
      const tokenValue = await onIssueToken('published', 'published')
      const form = document.createElement('form')
      form.method = 'POST'
      form.action = endpoint
      form.target = '_blank'
      const input = document.createElement('input')
      input.type = 'hidden'
      input.name = 'token'
      input.value = tokenValue
      form.append(input)
      document.body.append(form)
      form.requestSubmit()
      form.remove()
    } catch { setIssueFailed(true) }
  }

  async function createShare() {
    if (!onIssueToken) return
    setShareBusy(true)
    try {
      const tokenValue = await onIssueToken(resolvedPerspective(), 'share', {
        ...(sharePassword ? { password: sharePassword } : {}),
        ...(shareUseLimit && Number.isSafeInteger(Number(shareUseLimit)) && Number(shareUseLimit) > 0 ? { useLimit: Number(shareUseLimit) } : {}),
      })
      const url = new URL('/api/presentation/share', window.location.origin)
      url.hash = tokenValue
      setShareUrl(url.href)
      try { await navigator.clipboard.writeText(url.href) } catch { /* The share URL remains available to copy manually. */ }
      if (onListShares) setShares(await onListShares())
    } catch { setIssueFailed(true) }
    finally { setShareBusy(false) }
  }

  async function revokeShare(jti: string) {
    if (!onRevokeShare) return
    setShareBusy(true)
    try { await onRevokeShare(jti); setShares(current => current.filter(share => share.jti !== jti)) }
    catch { setIssueFailed(true) }
    finally { setShareBusy(false) }
  }

  return <>
    <IconButton type="button" size="small" variant="ghost" aria-label={t('developer.presentation.open')} onClick={() => void show()}>
      <Icon icon={Window} />
    </IconButton>
    {issueFailed && <span role="alert">{t('developer.presentation.issueFailed')}</span>}
    {open && <FocusModal open onOpenChange={value => { setOpen(value); onOpenChange?.(value); if (!value) localStorage.setItem(sessionKey, JSON.stringify({ active: false, perspective, releaseId, simulationTime })) }}>
      <FocusModal.Content className={expanded ? 'fixed inset-0 h-dvh w-screen max-w-none rounded-none' : 'max-w-none'}>
        <FocusModal.Header className="min-h-12 py-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Select value={perspective} onValueChange={value => void changePerspective(value)} aria-label={t('developer.presentation.perspective')}>
              <Select.Trigger className="w-32"><Select.Value /></Select.Trigger>
              <Select.Content><Select.Item value="published">{t('editor.document.published')}</Select.Item><Select.Item value="draft">{t('developer.presentation.draft')}</Select.Item><Select.Item value="release">{t('developer.presentation.release')}</Select.Item><Select.Item value="time">{t('developer.presentation.time')}</Select.Item></Select.Content>
            </Select>
            {perspective === 'release' && <><Input aria-label={t('developer.presentation.releaseId')} value={releaseId} onChange={event => setReleaseId(event.target.value)} /><Button type="button" size="sm" onClick={() => void applyPerspective()}>{t('developer.presentation.apply')}</Button></>}
            {perspective === 'time' && <><Input type="range" min={-720} max={8760} aria-label={t('developer.presentation.time')}
              value={simulationTime ? Math.round((Date.parse(simulationTime) - Date.now()) / 3600000) : 0}
              onChange={event => { const date = new Date(Date.now() + Number(event.target.value) * 3600000)
                setSimulationTime(new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)) }} />
              <Input type="datetime-local" aria-label={t('developer.presentation.time')} value={simulationTime} onChange={event => setSimulationTime(event.target.value)} /><Button type="button" size="sm" onClick={() => void applyPerspective()}>{t('developer.presentation.apply')}</Button></>}
            <Select value={mode} onValueChange={value => setMode(String(value))} aria-label={t('developer.presentation.mode')}>
              <Select.Trigger className="w-28"><Select.Value /></Select.Trigger>
              <Select.Content><Select.Item value="edit"><Icon icon={PencilSquare} />{t('developer.presentation.edit')}</Select.Item><Select.Item value="preview"><Icon icon={Eye} />{t('developer.presentation.preview')}</Select.Item></Select.Content>
            </Select>
            <Select value={String(width)} onValueChange={value => setWidth(value === 'full' ? 'full' : Number(value))} aria-label={t('developer.presentation.viewport')}>
              <Select.Trigger className="w-32"><Select.Value /></Select.Trigger>
              <Select.Content><Select.Item value="full"><Icon icon={ComputerDesktop} />{t('developer.presentation.responsive')}</Select.Item>{breakpoints.map((value, index) => <Select.Item key={value} value={String(value)}><Icon icon={index === 0 ? ComputerDesktop : index === 1 ? Tablet : Phone} />{value}px</Select.Item>)}</Select.Content>
            </Select>
            {perspective !== 'time' && model && <label className="flex items-center gap-1 text-xs">{t('developer.presentation.target')}
              <select value={writeRelease ? 'release' : 'draft'} onChange={event => setWriteRelease(event.target.value === 'release')}>
                <option value="draft">{t('developer.presentation.draft')}</option>
                {perspective === 'release' && <option value="release">{t('developer.presentation.release')}</option>}
              </select>
            </label>}
            {perspective !== 'time' && !writeRelease && publishAction}
            <IconButton type="button" variant="ghost" size="small" aria-label={t('developer.presentation.refresh')} onClick={() => void refreshPreview()}><Icon icon={ArrowPath} /></IconButton>
            <IconButton type="button" variant="ghost" size="small" aria-label={t('developer.presentation.openPublished')} onClick={() => void openPublished()}><Icon icon={Globe} /></IconButton>
            <IconButton type="button" variant="ghost" size="small" aria-label={t('developer.presentation.expand')} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}><Icon icon={ArrowsPointingOut} /></IconButton>
            <IconButton type="button" variant="ghost" size="small" aria-label={t('developer.presentation.detach')} onClick={() => { window.open(window.location.href, 'aonida-presentation', 'popup,width=1440,height=900') }}><Icon icon={ArrowsPointingOut} /></IconButton>
            <details className="relative" onToggle={event => { if (event.currentTarget.open && onListShares) void onListShares().then(setShares).catch(() => setIssueFailed(true)) }}><summary className="flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-sm"><Icon icon={Link} />{t('developer.presentation.share')}</summary><div className="absolute end-0 top-full z-10 grid w-72 gap-2 rounded-md border bg-ui-bg-base p-3 shadow-elevation-modal"><label className="grid gap-1">{t('developer.presentation.sharePassword')}<Input type="password" autoComplete="new-password" value={sharePassword} onChange={event => setSharePassword(event.target.value)} /></label><label className="grid gap-1">{t('developer.presentation.shareUseLimit')}<Input type="number" min={1} value={shareUseLimit} onChange={event => setShareUseLimit(event.target.value)} /></label><Button type="button" size="sm" loading={shareBusy} onClick={() => void createShare()}>{t('developer.presentation.createShare')}</Button>{shareUrl && <a className="break-all text-ui-fg-interactive underline" href={shareUrl}>{shareUrl}</a>}{shares.map(share => <div key={share.jti} className="flex items-center justify-between gap-2 text-xs"><span>{share.model} · {share.uses}/{share.limit}</span><Button type="button" variant="secondary" size="sm" disabled={shareBusy} onClick={() => void revokeShare(share.jti)}>{t('developer.presentation.revokeShare')}</Button></div>)}</div></details>
            <IconButton type="button" variant="ghost" size="small" aria-label={t('developer.presentation.openNewTab')} onClick={() => { if (currentUrl) window.open(currentUrl, '_blank', 'noopener,noreferrer') }}><Icon icon={ArrowUpRightOnBox} /></IconButton>
          </div>
        </FocusModal.Header>
        {warnings.map(warning => <div key={warning} role="status" className="px-4 py-1 text-ui-fg-subtle">{warning}</div>)}
        <FocusModal.Body className="min-h-0 p-0">
          <div className={mode === 'preview' || perspective === 'time' ? 'grid h-full min-h-0 grid-cols-1' : 'grid h-full min-h-0 grid-cols-[minmax(0,1fr)_20rem]'}>
            <div className="flex min-h-0 justify-center overflow-auto bg-ui-bg-subtle">
              {activeToken ? <form ref={bootstrapForm} action={endpoint} method="post" target="presentation-preview" className="hidden">
                <input type="hidden" name="token" value={activeToken} />
                {!model && <input type="hidden" name="site" value="1" />}
              </form> : null}
              <iframe ref={frame} name="presentation-preview" title={t('developer.presentation.frameTitle')} className="h-full border-0 bg-white"
                style={{ width: width === 'full' ? '100%' : `${width}px`, flexShrink: 0 }} />
            </div>
            {mode === 'edit' && perspective !== 'time' && <aside className="min-h-0 border-s border-ui-border-base">
              {participants?.length ? <div role="status" className="flex items-center gap-1 px-3 py-2"><Icon icon={Users} />{participants.map(person => person.name).join(', ')}</div> : null}
              {locked && <div role="status" className="flex items-center gap-1 px-3 py-2"><Icon icon={LockClosedSolid} />{t('editor.document.resolveConflict')}</div>}
              <Tabs value={tab} onValueChange={setTab}>
                <Tabs.List aria-label={t('developer.presentation.inspector')}>
                  <Tabs.Trigger value="fields"><Icon icon={DocumentText} />{t('developer.presentation.fields')}</Tabs.Trigger>
                  <Tabs.Trigger value="history"><Icon icon={History} />{t('developer.presentation.history')}</Tabs.Trigger>
                  <Tabs.Trigger value="conflicts"><Icon icon={ExclamationCircle} />{t('developer.presentation.conflicts')}</Tabs.Trigger>
                </Tabs.List>
                <Tabs.Content value={tab} className="min-h-0 overflow-auto p-4">{tab === 'fields' ? selectedField && renderInspectorField ? <><Button type="button" variant="ghost" onClick={() => setSelectedField(undefined)}>← {t('developer.presentation.fields')}</Button>{renderInspectorField(selectedField, writeRelease ? releaseId : undefined, () => {
                  frame.current?.contentWindow?.postMessage({ type: 'document-changed', model, documentId }, origin)
                })}</> : <ul className="grid gap-1">{fields.map(field => <li key={field.path}><Button type="button" variant="ghost" className="w-full justify-start" onClick={() => setSelectedField(field.path)}>{field.label}</Button></li>)}</ul> : tab === 'history' ? renderInspectorHistory ?? <p className="text-ui-fg-subtle">{t('developer.presentation.historyEmpty')}</p> : renderInspectorConflicts?.(() => { setOpen(false); onOpenChange?.(false) }) ?? <p className="text-ui-fg-subtle">{t('developer.presentation.conflictsEmpty')}</p>}</Tabs.Content>
              </Tabs>
            </aside>}
          </div>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>}
    <span className="sr-only" aria-live="polite" />
  </>
}
