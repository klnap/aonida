"use client"

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { beginDrop, selectionKey, targetKey, type DropIntent, type DropSource, type DropTarget } from './drop-operation.js'
import { trackDropPointer } from './drop-pointer.js'

type Session = {
  operation: NonNullable<ReturnType<typeof beginDrop>>
  handle: HTMLButtonElement
  source: () => DropSource
  stop?: () => void
  timer?: ReturnType<typeof setTimeout>
  hover?: HTMLElement
  key?: string
  pending?: boolean
}
interface Surface {
  targets: Map<HTMLElement, DropTarget>
  active: Session | null
  start(handle: HTMLButtonElement, source: () => DropSource, pointer?: PointerEvent): void
  navigate(direction: number): void
  submit(): void
  cancel(handle?: HTMLButtonElement): void
}
export const DropScope = createContext('')
const Context = createContext<Surface | null>(null)

export function useDropIntent(intent: DropIntent) {
  return useContext(Context)?.active?.source().intents.includes(intent) ?? false
}

function useSurface() {
  const surface = useContext(Context)
  if (!surface) throw new Error('Drop controls require a Dashboard drop surface.')
  return surface
}

export function DropSurface({ scope, children }: { scope: string; children: ReactNode }) {
  const { t } = useTranslation('dashboard')
  const [targets] = useState(() => new Map<HTMLElement, DropTarget>())
  const current = useRef<Session | null>(null)
  const [view, show] = useState({ scope, message: '', active: null as Session | null })
  function update(active: Session | null, message: string) {
    show({ scope, active: active && { ...active }, message })
  }
  function clear(session: Session) {
    clearTimeout(session.timer)
    session.stop?.()
    current.current = null
  }
  function cancel(handle?: HTMLButtonElement) {
    const session = current.current
    if (!session || session.pending || handle && session.handle !== handle) return
    clear(session)
    session.operation.cancel()
    if (!handle) session.handle.focus({ preventScroll: true })
    update(null, t('drop.cancelled'))
  }
  useLayoutEffect(() => {
    show({ scope, active: null, message: '' })
    return () => {
      const session = current.current
      if (session) {
        clear(session)
        session.operation.cancel()
      }
    }
  }, [scope])
  function ordered(session: Session) {
    const { intents } = session.source()
    return [...targets].filter(([node, target]) => intents.includes(target.intent) && node.isConnected && node.getClientRects().length)
      .map(([node]) => node)
      .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
  }
  function locate(session: Session, hit: Element | null) {
    const { intents } = session.source()
    for (let node = hit; node; node = node.parentElement) {
      if (!(node instanceof HTMLElement)) continue
      const target = targets.get(node)
      if (target && intents.includes(target.intent)) return node
    }
  }
  function hover(session: Session, node?: HTMLElement) {
    if (session.pending || current.current !== session) return
    const target = node && targets.get(node)
    if (node && node === session.hover && session.key === (target && targetKey(target))) return
    clearTimeout(session.timer)
    delete session.hover
    delete session.key
    if (!target || !node) return update(session, t('drop.pickup', { count: session.operation.items.length }))
    session.hover = node
    session.key = targetKey(target)
    const result = session.operation.evaluate(session.source(), target)
    if (result?.decision !== true) return update(session, result?.decision || t('drop.denied'))
    if (target.expand) session.timer = setTimeout(() => {
      const match = targets.get(node)
      if (current.current === session && match && session.key === targetKey(match) &&
        session.operation.evaluate(session.source(), match)?.decision === true) match.expand?.()
    }, 550)
    const nodes = ordered(session)
    update(session, t('drop.position', { label: target.label, position: nodes.indexOf(node) + 1, total: nodes.length }))
  }
  function navigate(direction: number) {
    const session = current.current
    if (!session || session.pending) return
    const nodes = ordered(session)
    if (!nodes.length) return
    const index = session.hover ? nodes.indexOf(session.hover) : direction > 0 ? -1 : 0
    const node = nodes[(index + direction + nodes.length) % nodes.length]
    node?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    hover(session, node)
  }
  function submit() {
    const session = current.current
    if (!session || session.pending) return
    const target = session.hover && targets.get(session.hover)
    if (!target || !session.key) return cancel()
    session.pending = true
    clearTimeout(session.timer)
    update(session, t('drop.pending'))
    const finish = (message: string) => {
      if (current.current !== session) return
      clear(session)
      if (session.handle.isConnected) session.handle.focus({ preventScroll: true })
      update(null, message)
      // A settled query can remove the focused row in React's next commit.
      requestAnimationFrame(() => {
        if (!session.handle.isConnected && document.activeElement === document.body) session.source().restoreFocus?.()
      })
    }
    void session.operation.finish(session.source(), target, session.key).then(ok =>
      finish(ok ? t('drop.done') : t('drop.denied')), () => finish(t('drop.failed')))
  }
  function start(handle: HTMLButtonElement, source: () => DropSource, pointer?: PointerEvent) {
    if (current.current) return
    const operation = beginDrop(source())
    if (!operation) return
    const session: Session = { operation, handle, source }
    current.current = session
    if (!pointer) {
      update(session, t('drop.pickup', { count: operation.items.length }))
      return
    }
    session.stop = trackDropPointer(handle, pointer, {
      move(hit) { hover(session, locate(session, hit)) },
      finish(hit) {
        const node = locate(session, hit)
        if (!node || session.hover && session.hover !== node) return cancel()
        if (!session.hover) hover(session, node)
        submit()
      },
      cancel: () => cancel(),
    })
  }
  const active = view.scope === scope ? view.active : null
  return <DropScope.Provider value={scope}><Context.Provider value={{ targets, active, start, navigate, submit, cancel }}>
    {children}
    <div role="status" aria-atomic="true" className="sr-only">{view.scope === scope && view.message}</div>
    {active && <div className="pointer-events-none fixed bottom-4 start-4 z-50 rounded border bg-ui-bg-base p-2 motion-reduce:transition-none" aria-hidden>
      {active.source().preview}
      {active.source().label} ({active.operation.items.length}) {'·'} {view.message}
    </div>}
  </Context.Provider></DropScope.Provider>
}

export function DropHandle({ source }: { source: DropSource }) {
  const surface = useSurface()
  const ref = useRef<HTMLButtonElement>(null)
  const latest = useRef(source)
  useLayoutEffect(() => { latest.current = source })
  const key = JSON.stringify([selectionKey(source.items), source.intents, source.label, source.revision])
  useLayoutEffect(() => {
    const handle = ref.current
    return () => {
      if (!handle) return
      surface.cancel(handle)
      if (document.activeElement !== handle || !latest.current.restoreFocus) return
      requestAnimationFrame(() => {
        if (!handle.isConnected && document.activeElement === document.body) latest.current.restoreFocus?.()
      })
    }
  }, [key])
  const picked = Boolean(surface.active && surface.active.handle === ref.current)
  return <button type="button" ref={ref} data-drop-handle aria-pressed={picked} aria-busy={picked && surface.active?.pending}
    className="touch-none cursor-grab select-none focus-visible:outline-2"
    disabled={!source.items.length || !source.intents.length}
    onPointerDown={event => {
      if (event.isPrimary && event.button === 0 && !picked)
        surface.start(event.currentTarget, () => latest.current, event.nativeEvent)
    }}
    onClick={event => {
      event.stopPropagation()
      if (event.detail > 0) return
      if (picked) surface.submit()
      else surface.start(event.currentTarget, () => latest.current)
    }}
    onKeyDown={event => {
      if (!picked) return
      if (event.key === 'Tab') return surface.cancel()
      if (event.key === 'Escape') surface.cancel()
      else if (event.key === 'Enter' || event.key === ' ') surface.submit()
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') surface.navigate(event.key === 'ArrowDown' ? 1 : -1)
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        surface.navigate((event.key === 'ArrowRight') !== (getComputedStyle(event.currentTarget).direction === 'rtl') ? 1 : -1)
      else return
      event.preventDefault()
      event.stopPropagation()
    }}>{source.label}</button>
}

export function DropZone({ target, children }: { target: DropTarget; children: ReactNode }) {
  const { targets, active } = useSurface()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    targets.set(node, target)
    return () => { targets.delete(node) }
  }, [targets, target])
  const over = active && active.hover === ref.current && active.key === targetKey(target)
  const accepted = active && !active.pending && active.operation.evaluate(active.source(), target)?.decision === true
  return <div ref={ref} data-drop-compatible={active ? Boolean(accepted) : undefined}
    data-drop-intent={over ? target.intent : undefined}
    className="data-[drop-compatible=true]:outline-dashed data-[drop-intent]:outline-2 data-[drop-intent=before]:border-t-4 data-[drop-intent=after]:border-b-4">
    {children}
  </div>
}
