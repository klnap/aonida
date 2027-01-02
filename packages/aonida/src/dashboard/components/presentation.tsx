import { createContext, useContext, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUpRightOnBox, ComputerDesktop, DocumentText, Eye, Link, LockClosedSolid, PencilSquare, Phone, Tablet, Users, Window,
} from '../../icons.js'
import { Toolbar } from './toolbar.js'
import { Heading } from './ui/typography.js'
import { FocusModal } from './ui/focus-modal.js'
import { Icon } from './ui/icon.js'
import { Button, IconButton } from './ui/button.js'
import { Input } from './ui/input.js'
import { Select } from './ui/select.js'
import { Spinner } from './ui/spinner.js'
import { Tooltip } from './ui/tooltip.js'
import { Tabs } from './ui/tabs.js'

export type PresentationPerspective = 'draft' | 'published' | { release: string } | { at: string }

type PageDocument = { model: string; documentId: string }
export const PresentationDocumentView = createContext<ComponentType<{ model: string; id: string }> | null>(null)
export const PreviewText = createContext<((field: string, value: string, settled?: boolean, path?: string) => void) | null>(null)
export const PresentationInspector = createContext<{
  toggle: ReactNode
  toolbar: HTMLDivElement
  field: string | undefined
  release: string | undefined
  refresh: () => void
  locale: string | undefined
} | null>(null)

export type PresentationMessage =
  | { type: 'documents'; url: string; documents: PageDocument[] }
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
    case 'documents': return typeof message.url === 'string' && Array.isArray(message.documents) &&
      message.documents.every(item => item && typeof item.model === 'string' && item.model && typeof item.documentId === 'string' && item.documentId)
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

const inspectorWidthKey = 'aonida.presentation.inspectorWidth'
const defaultInspectorWidth = 400
const minPaneWidth = 280

function ResizableInspector({ children, hidden }: { children: ReactNode; hidden: boolean }) {
  const { t } = useTranslation('dashboard')
  const panel = useRef<HTMLElement>(null)
  const [availableWidth, setAvailableWidth] = useState<number>()
  useEffect(() => {
    const body = panel.current?.parentElement
    if (!body) return
    const observer = new ResizeObserver(() => setAvailableWidth(body.clientWidth))
    observer.observe(body)
    return () => observer.disconnect()
  }, [])

  const [preferredWidth, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(inspectorWidthKey))
      if (Number.isFinite(saved) && saved > 0) return Math.max(minPaneWidth, Math.round(saved))
    } catch { /* Storage is optional. */ }
    return defaultInspectorWidth
  })
  const totalWidth = availableWidth ?? preferredWidth + minPaneWidth
  const minInspectorWidth = Math.min(minPaneWidth, Math.floor(totalWidth / 2))
  const maxInspectorWidth = totalWidth - minInspectorWidth
  const clampInspectorWidth = (size: number) => Math.max(minInspectorWidth, Math.min(maxInspectorWidth, Math.round(size)))
  const width = clampInspectorWidth(preferredWidth)
  const [drag, setDrag] = useState<{ pointerId: number; x: number; width: number } | null>(null)

  useEffect(() => {
    if (drag) return
    try { localStorage.setItem(inspectorWidthKey, String(preferredWidth)) } catch { /* Storage is optional. */ }
  }, [drag, preferredWidth])

  return <aside ref={panel} hidden={hidden} className="relative flex hidden:hidden min-h-0 min-w-0 max-w-full shrink-0 flex-col border-r border-ui-border-base ps-6 pt-4" style={{ width }}>
    {drag && <div aria-hidden="true" className="fixed inset-0 z-40 cursor-col-resize select-none" />}
    <div role="separator" aria-orientation="vertical" aria-label={t('developer.presentation.inspector')}
      aria-valuemin={minInspectorWidth} aria-valuemax={maxInspectorWidth} aria-valuenow={width} tabIndex={0}
      data-resizing={drag ? '' : undefined}
      className="absolute inset-y-0 -right-1 z-50 w-2 cursor-col-resize touch-none select-none outline-hidden after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 hover:after:bg-ui-bg-interactive focus-visible:after:bg-ui-bg-interactive data-resizing:after:bg-ui-bg-interactive"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setDrag({ pointerId: event.pointerId, x: event.clientX, width })
      }}
      onPointerMove={event => {
        if (drag?.pointerId === event.pointerId) setWidth(clampInspectorWidth(drag.width + event.clientX - drag.x))
      }}
      onLostPointerCapture={event => {
        if (drag?.pointerId === event.pointerId) setDrag(null)
      }}
      onDoubleClick={() => setWidth(defaultInspectorWidth)}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        setWidth(clampInspectorWidth(width + (event.key === 'ArrowRight' ? 10 : -10)))
      }} />
    {children}
  </aside>
}

export function Presentation({ endpoint, token, panel, participants, locked, breakpoints = [1440, 768, 390], model, documentId, revision, onMessage, onIssueToken, onListShares, onRevokeShare, onOpenChange, renderToolbar, renderForm, onFocusField, locale }: {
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
  renderToolbar?: (trigger?: ReactNode, release?: boolean) => ReactNode
  renderForm?: (release: string | undefined, refresh: () => void) => ReactNode
  onFocusField?: (path: string) => void
  locale?: string | undefined
}) {
  const { t } = useTranslation('dashboard')
  const EmbeddedDocument = useContext(PresentationDocumentView)
  const frame = useRef<HTMLIFrameElement>(null)
  const bootstrapForm = useRef<HTMLFormElement>(null)
  const submittedToken = useRef<string | undefined>(undefined)
  const [documents, setDocuments] = useState<PageDocument[]>([])
  const pageUrl = useRef('')
  const [open, setOpen] = useState(false)
  const [previewOnly, setPreviewOnly] = useState(false)
  const [activeToken, setActiveToken] = useState(token)
  const [loading, setLoading] = useState(false)
  const previewRequest = useRef(0)
  async function loadPreview(view: PresentationPerspective) {
    const request = ++previewRequest.current
    setLoading(true)
    setIssueFailed(false)
    try {
      const next = onIssueToken ? await onIssueToken(view, 'live') : token
      if (request !== previewRequest.current) return false
      if (!next) throw new Error('Missing Presentation token')
      setActiveToken(next)
      return true
    } catch {
      if (request === previewRequest.current) {
        setLoading(false)
        setIssueFailed(true)
      }
      return false
    }
  }
  const [width, setWidth] = useState<number | 'full'>('full')
  const [inspected, setInspected] = useState<PageDocument>()
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const [perspective, setPerspective] = useState<'draft' | 'published' | 'release'>('draft')
  const [releaseId, setReleaseId] = useState('')
  const [pendingRelease, setPendingRelease] = useState('')
  const [writeRelease, setWriteRelease] = useState(false)
  const [tab, setTab] = useState('edit')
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
      if (saved) { const state = JSON.parse(saved) as { width?: number | 'full' }
        if (state.width === 'full' || typeof state.width === 'number') setWidth(state.width)
      }
    } catch { /* Invalid local preference is ignored. */ }
  }, [])
  useEffect(() => {
    try { localStorage.setItem('aonida.presentation.view', JSON.stringify({ width })) } catch { /* Storage is optional. */ }
  }, [width])
  useEffect(() => {
    if (restoredSession.current) return
    restoredSession.current = true
    try {
      const saved = sessionStorage.getItem(sessionKey)
      if (!saved) return
      const state = JSON.parse(saved) as { active?: boolean; previewOnly?: boolean; perspective?: 'draft' | 'published' | 'release'; releaseId?: string }
      if (!state.active) return
      const next = state.perspective === 'published' || state.perspective === 'release' ? state.perspective : 'draft'
      setPreviewOnly(state.previewOnly === true)
      setPerspective(next)
      setWriteRelease(next === 'release')
      if (state.releaseId) { setReleaseId(state.releaseId); setPendingRelease(state.releaseId) }
      setTab('edit')
      setOpen(true)
      onOpenChange?.(true)
      const readPerspective: PresentationPerspective = next === 'release' ? { release: state.releaseId ?? '' }
        : next
      void loadPreview(readPerspective)
    } catch { sessionStorage.removeItem(sessionKey) }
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
      else { setLoading(false); setIssueFailed(true) }
    }
    frameId = requestAnimationFrame(submitWhenMounted)
    return () => cancelAnimationFrame(frameId)
  }, [open, activeToken])

  useEffect(() => {
    if (!open) return
    frame.current?.contentWindow?.postMessage({ type: 'viewport', width: width === 'full' ? frame.current.clientWidth : width }, origin)
    sendMode()
  }, [open, width, perspective, releaseId, origin, currentUrl, previewOnly])

  function sendMode() {
    frame.current?.contentWindow?.postMessage({
      type: 'perspective-changed', perspective: resolvedPerspective(), mode: previewOnly ? 'preview' : 'edit',
    }, origin)
    if (previewOnly) syncHighlight(null)
  }

  useEffect(() => {
    if (!open || model) return
    const close = () => setOpen(false)
    window.addEventListener('aonida:open-presentation-document', close)
    return () => window.removeEventListener('aonida:open-presentation-document', close)
  }, [open, model])

  const editPanel = useRef<HTMLDivElement>(null)
  function syncHighlight(target: Element | null, reveal = false) {
    const field = target?.closest<HTMLElement>('[data-editorial-schema-path]')?.dataset.editorialSchemaPath
    const document = inspected ?? { model, documentId }
    frame.current?.contentWindow?.postMessage({
      type: 'highlight-field', model: document.model, documentId: document.documentId, field: field ?? null, reveal,
    }, origin)
  }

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
      if (frame.current && (message.type === 'ready' || message.type === 'focus-field')) {
        const color = getComputedStyle(frame.current).getPropertyValue('--bg-interactive').trim()
        frame.current.contentWindow?.postMessage({ type: 'highlight-color', color }, origin)
      }
      if (previewOnly && message.type === 'focus-field') return
      if (message.type === 'ready') {
        sendMode()
        if (panel && message.models) setWarnings([
          ...(message.missingParameter ? [t('developer.presentation.missingParameter')] : []),
          ...(model && !message.models.includes(model) ? [t('developer.presentation.missingRoute', { model })] : []),
          ...panel.models.filter(item => !item.presentation && message.models?.includes(item.id))
            .map(item => t('developer.presentation.disabledRoute', { model: item.id })),
          ...(message.locales ?? []).filter(locale => !panel.locales.includes(locale))
            .map(locale => t('developer.presentation.unknownLocale', { locale })),
        ])
      }
      if (message.type === 'navigate' || message.type === 'documents') {
        let next: URL
        try { next = new URL(message.url, origin) } catch { return }
        if (next.origin !== origin || next.username || next.password) return
        if (message.type === 'documents') {
          if (next.href !== pageUrl.current) return
          setDocuments(message.documents)
          if (editPanel.current?.contains(document.activeElement)) syncHighlight(document.activeElement)
          if (!model) setInspected(current => message.documents.find(item => item.model === current?.model && item.documentId === current.documentId) ?? message.documents[0])
          return
        }
        if (pageUrl.current !== next.href) {
          pageUrl.current = next.href
          setCurrentUrl(next.href)
          setDocuments([])
          setInspected(undefined)
          setSelectedField(undefined)
          setTab('edit')
        }
      }
      if (message.type === 'focus-field') {
        setTab('edit')
        setInspected(message.model === model && message.documentId === documentId ? undefined : message)
        setSelectedField(message.field)
      }
      onMessage?.(message)
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [open, origin, onMessage, model, documentId, inspected, panel, t, previewOnly, perspective, releaseId])

  useEffect(() => {
    if (inspected || !selectedField || !open || !onFocusField) return
    const id = requestAnimationFrame(() => { onFocusField(selectedField); setSelectedField(undefined) })
    return () => cancelAnimationFrame(id)
  }, [inspected, selectedField, open, onFocusField])

  function resolvedPerspective(): PresentationPerspective {
    if (perspective === 'release') return { release: releaseId }
    return perspective
  }

  async function show() {
    try {
      submittedToken.current = undefined
      setActiveToken(undefined)
      void loadPreview(resolvedPerspective())
      setPreviewOnly(false)
      pageUrl.current = ''
      setCurrentUrl('')
      setInspected(undefined)
      setDocuments([])
      setSelectedField(undefined)
      setTab('edit')
      setOpen(true)
      onOpenChange?.(true)
      sessionStorage.setItem(sessionKey, JSON.stringify({ active: true, perspective, releaseId }))
    } catch { setIssueFailed(true) }
  }

  async function changePerspective(value: string) {
    if (value !== 'draft' && value !== 'published' && value !== 'release') return
    setPerspective(value)
    setWriteRelease(false)
    if (value === 'release') {
      setPendingRelease(releaseId)
      if (!releaseId) return
      setWriteRelease(true)
    }
    sessionStorage.setItem(sessionKey, JSON.stringify({ active: true, previewOnly, perspective: value, releaseId }))
    await loadPreview(value === 'release' ? { release: releaseId } : value)
  }

  async function applyPerspective() {
    const release = pendingRelease.trim()
    if (!release || !onIssueToken) return
    try {
      if (!await loadPreview({ release })) return
      setReleaseId(release)
      setWriteRelease(true)
      sessionStorage.setItem(sessionKey, JSON.stringify({ active: true, previewOnly, perspective, releaseId: release }))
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

  const previewText = (field: string, value: string, settled = false) => {
    const target = inspected ?? { model, documentId }
    if (!target.model || !target.documentId || perspective === 'published' || (perspective === 'release' && !writeRelease)) return
    frame.current?.contentWindow?.postMessage({
      type: 'preview-text', model: target.model, documentId: target.documentId, field, value, settled,
    }, origin)
  }

  function closePresentation() {
    previewRequest.current++
    setOpen(false)
    onOpenChange?.(false)
    sessionStorage.removeItem(sessionKey)
    if (perspective === 'release' && !releaseId) setPerspective('draft')
  }

  const toggle = <Tooltip content={t('developer.presentation.open')}>
    <IconButton type="button" size="small" variant="ghost" aria-label={t('developer.presentation.open')}
      aria-pressed={open} className="aria-pressed:bg-ui-bg-base-pressed"
      onClick={() => open ? closePresentation() : void show()}>
      <Icon icon={Window} />
    </IconButton>
  </Tooltip>
  const loadingIndicator = <div role="status" aria-label={t('common.status.loading')}
    className="grid h-full min-h-24 place-items-center text-ui-fg-subtle">
    <Spinner size={24} />
  </div>
  const formAction = t(previewOnly ? 'developer.presentation.showForm' : 'developer.presentation.hideForm')
  const items = model && documentId && !documents.some(item => item.model === model && item.documentId === documentId)
    ? [{ model, documentId }, ...documents] : documents
  return <>
    {!open && (renderToolbar ? renderToolbar(toggle) : toggle)}
    {!open && issueFailed && <span role="alert">{t('developer.presentation.issueFailed')}</span>}
    {open && <FocusModal open onOpenChange={value => { if (!value) closePresentation() }}>
      <FocusModal.Content>
        <FocusModal.Header>
          <FocusModal.Title asChild><Heading level="h2">{t('developer.presentation.open')}</Heading></FocusModal.Title>
        </FocusModal.Header>
        <Toolbar className="@container sticky top-0 z-20 shrink-0 border-b border-ui-border-base bg-ui-bg-base px-6 py-2">
          <Select value={perspective} onValueChange={value => void changePerspective(value)} aria-label={t('developer.presentation.perspective')}>
            <Select.Trigger className="w-32"><Select.Value>{perspective === 'published' ? t('common.status.published') : perspective === 'draft' ? t('developer.presentation.draft') : t('developer.presentation.release')}</Select.Value></Select.Trigger>
            <Select.Content><Select.Item value="published">{t('common.status.published')}</Select.Item><Select.Item value="draft">{t('developer.presentation.draft')}</Select.Item><Select.Item value="release">{t('developer.presentation.release')}</Select.Item></Select.Content>
          </Select>
          {perspective === 'release' && <><Input className="w-40" aria-label={t('developer.presentation.releaseId')} value={pendingRelease} onChange={event => setPendingRelease(event.target.value)} /><Button type="button" size="sm" onClick={() => void applyPerspective()}>{t('developer.presentation.apply')}</Button></>}
          <Select value={String(width)} onValueChange={value => setWidth(value === 'full' ? 'full' : Number(value))} aria-label={t('developer.presentation.viewport')}>
            <Select.Trigger className="w-32"><Select.Value>{width === 'full' ? t('developer.presentation.responsive') : t('developer.presentation.viewportWidth', { width })}</Select.Value></Select.Trigger>
            <Select.Content><Select.Item value="full"><Icon icon={ComputerDesktop} />{t('developer.presentation.responsive')}</Select.Item>{breakpoints.map((value, index) => <Select.Item key={value} value={String(value)}><Icon icon={index === 0 ? ComputerDesktop : index === 1 ? Tablet : Phone} />{t('developer.presentation.viewportWidth', { width: value })}</Select.Item>)}</Select.Content>
          </Select>
          {perspective === 'release' && releaseId && (model || inspected) && <label className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs">{t('developer.presentation.target')}
            <select value={writeRelease ? 'release' : 'draft'} onChange={event => setWriteRelease(event.target.value === 'release')}>
              <option value="draft">{t('developer.presentation.draft')}</option>
              {perspective === 'release' && <option value="release">{t('developer.presentation.release')}</option>}
            </select>
          </label>}
          <Tooltip content={formAction}>
            <IconButton type="button" size="small" variant="ghost" aria-label={formAction}
              aria-pressed={previewOnly} className="aria-pressed:bg-ui-bg-base-pressed"
              onClick={() => {
                setPreviewOnly(!previewOnly)
                sessionStorage.setItem(sessionKey, JSON.stringify({ active: true, previewOnly: !previewOnly, perspective, releaseId }))
              }}>
              <Icon icon={Eye} />
            </IconButton>
          </Tooltip>
          <details className="relative" onToggle={event => { if (event.currentTarget.open && onListShares) void onListShares().then(setShares).catch(() => setIssueFailed(true)) }}><summary className="flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-sm"><Icon icon={Link} />{t('developer.presentation.share')}</summary><div className="absolute end-0 top-full z-10 grid w-72 gap-2 rounded-md border bg-ui-bg-base p-3 shadow-elevation-modal"><label className="grid gap-1">{t('developer.presentation.sharePassword')}<Input type="password" autoComplete="new-password" value={sharePassword} onChange={event => setSharePassword(event.target.value)} /></label><label className="grid gap-1">{t('developer.presentation.shareUseLimit')}<Input type="number" min={1} value={shareUseLimit} onChange={event => setShareUseLimit(event.target.value)} /></label><Button type="button" size="sm" loading={shareBusy} onClick={() => void createShare()}>{t('developer.presentation.createShare')}</Button>{shareUrl && <a className="break-all text-ui-fg-interactive underline" href={shareUrl}>{shareUrl}</a>}{shares.map(share => <div key={share.jti} className="flex items-center justify-between gap-2 text-xs"><span>{share.model} · {share.uses}/{share.limit}</span><Button type="button" variant="secondary" size="sm" disabled={shareBusy} onClick={() => void revokeShare(share.jti)}>{t('developer.presentation.revokeShare')}</Button></div>)}</div></details>
          <IconButton type="button" variant="ghost" size="small" aria-label={t('developer.presentation.openNewTab')} onClick={() => { if (currentUrl) window.open(currentUrl, '_blank', 'noopener,noreferrer') }}><Icon icon={ArrowUpRightOnBox} /></IconButton>
          <div className="min-w-0 flex-[1_1_28rem]" ref={setToolbar}>{!inspected && (renderToolbar ? renderToolbar(toggle, writeRelease) : toggle)}</div>
        </Toolbar>
        {issueFailed && <span role="alert">{t('developer.presentation.issueFailed')}</span>}
        {warnings.map(warning => <div key={warning} role="status" className="px-4 py-1 text-ui-fg-subtle">{warning}</div>)}
        <FocusModal.Body scrollArea={false} className="flex overflow-hidden rtl:flex-row-reverse">
            <ResizableInspector hidden={previewOnly}>
              {participants?.length ? <div role="status" className="flex items-center gap-1 px-3 py-2"><Icon icon={Users} />{participants.map(person => person.name).join(', ')}</div> : null}
              {locked && <div role="status" className="flex items-center gap-1 px-3 py-2"><Icon icon={LockClosedSolid} />{t('editor.document.resolveConflict')}</div>}
              <Tabs className="min-h-0 flex-1 flex-col" value={tab} onValueChange={setTab}>
                <Tabs.List className="me-4 shrink-0" aria-label={t('developer.presentation.inspector')}>
                  <Tabs.Trigger value="edit"><Icon icon={PencilSquare} />{t('developer.presentation.edit')}</Tabs.Trigger>
                  <Tabs.Trigger value="documents"><Icon icon={DocumentText} />{t('developer.presentation.onPage')}</Tabs.Trigger>
                </Tabs.List>
                <Tabs.Content value="edit" keepMounted ref={editPanel}
                  onFocusCapture={event => {
                    setSelectedField(undefined)
                    syncHighlight(event.target, true)
                  }}
                  onClickCapture={event => {
                    if (event.target instanceof Element && event.target === document.activeElement) syncHighlight(event.target, true)
                  }}
                  onBlurCapture={event => {
                    if (!event.currentTarget.contains(event.relatedTarget)) syncHighlight(null)
                  }}
                  className="@container -ms-6 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto ps-6 pe-4 pb-4">
                  <PreviewText.Provider value={previewText}>
                  {inspected && toolbar && EmbeddedDocument ? <PresentationInspector.Provider value={{
                    toolbar, toggle, field: selectedField, locale, release: writeRelease ? releaseId : undefined,
                    refresh: () => frame.current?.contentWindow?.postMessage({ type: 'document-changed', model: inspected.model, documentId: inspected.documentId }, origin),
                  }}>
                    <Suspense fallback={loadingIndicator}><EmbeddedDocument model={inspected.model} id={inspected.documentId} /></Suspense>
                  </PresentationInspector.Provider> : renderForm ? renderForm(writeRelease ? releaseId : undefined, () => {
                    frame.current?.contentWindow?.postMessage({ type: 'document-changed', model, documentId }, origin)
                  }) : loading ? loadingIndicator : <p>{t('developer.presentation.noDocuments')}</p>}
                  </PreviewText.Provider>
                </Tabs.Content>
                <Tabs.Content value="documents" className="min-h-0 overflow-y-auto pe-4">
                  {!items.length && <p>{t('developer.presentation.noDocuments')}</p>}
                  <ul>{items.map(item => <li key={JSON.stringify([item.model, item.documentId])}>
                    <Button type="button" variant="ghost" className="h-auto w-full justify-start whitespace-normal text-start" onClick={() => {
                      setTab('edit')
                      setSelectedField(undefined)
                      setInspected(item.model === model && item.documentId === documentId ? undefined : item)
                    }}><span className="min-w-0 wrap-anywhere">{item.model}<br />{item.documentId}</span></Button>
                  </li>)}</ul>
                </Tabs.Content>
              </Tabs>
            </ResizableInspector>
            <div aria-busy={loading} className="relative min-h-0 min-w-0 flex-1 bg-ui-bg-subtle">
              {loading && <div className="absolute inset-0">{loadingIndicator}</div>}
              <div className="flex size-full justify-center overflow-auto motion-safe:transition-opacity motion-safe:duration-200"
                inert={loading} style={{ opacity: loading ? 0 : 1, transitionDuration: loading ? "0s" : undefined }}>
                {activeToken ? <form ref={bootstrapForm} action={endpoint} method="post" target="presentation-preview" className="hidden">
                  <input type="hidden" name="token" value={activeToken} />
                  {!model && <input type="hidden" name="site" value="1" />}
                </form> : null}
                <iframe key={activeToken} ref={frame} onLoad={event => {
                  // The initial about:blank load precedes the token POST.
                  if (submittedToken.current && event.currentTarget.contentDocument?.URL !== 'about:blank') setLoading(false)
                }} name="presentation-preview" title={t('developer.presentation.frameTitle')} className="h-full border-0 bg-white"
                  style={{ width: width === 'full' ? '100%' : `${width}px`, flexShrink: 0 }} />
              </div>
            </div>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>}
    <span className="sr-only" aria-live="polite" />
  </>
}
