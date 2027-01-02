'use client'

import { createContext, Fragment, useContext, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import type { PresentationContext } from './index.js'
import { recognizePresentationUrl } from './routes.js'
import { decodeSource, encodeSource } from 'aonida/presentation-stega'

const Context = createContext<PresentationContext>({ perspective: 'published' })
type PageDocument = { model: string; documentId: string }
type Runtime = {
  key: string
  providers: Map<symbol, readonly PageDocument[]>
  scheduleReport: () => void
  dispose: () => void
}
let activeRuntime: Runtime | undefined

function subscribe(runtime: Runtime, documents: readonly PageDocument[]) {
  const id = Symbol()
  runtime.providers.set(id, documents)
  runtime.scheduleReport()
  return () => {
    runtime.providers.delete(id)
    if (activeRuntime !== runtime) return
    if (runtime.providers.size) runtime.scheduleReport()
    else { runtime.dispose(); activeRuntime = undefined }
  }
}

export function PresentationProvider({ value, dashboardOrigin, routes, children, documents: queried }: { documents?: readonly PageDocument[]; value: PresentationContext; dashboardOrigin?: string; routes: Readonly<Record<string, string | Readonly<Record<string, string>>>>; children: ReactNode }) {
  const router = useRouter()
  const composing = useRef(false)
  const pendingRefresh = useRef(false)
  const pendingText = useRef(new Map<string, string>())
  useEffect(() => {
    if (!value.mode || !dashboardOrigin) return
    const key = `${dashboardOrigin}:${value.model ?? ''}:${value.documentId ?? ''}:${value.mode}`
    const existing = activeRuntime
    if (existing?.key === key) return subscribe(existing, queried ?? [])
    existing?.dispose()
    const providers = new Map<symbol, readonly PageDocument[]>()
    const send = (message: Record<string, unknown>) => window.parent.postMessage(message, dashboardOrigin)
    let edit = true
    const route = value.model && routes[value.model]
    const path = typeof route === 'string' ? route : route?.[value.locale ?? ''] ?? route?.en ?? Object.values(route ?? {})[0]
    send({ type: 'ready', models: Object.keys(routes),
      missingParameter: !!path?.includes('[') && window.location.pathname === '/' + encodeURIComponent(value.locale ?? ''),
      locales: [...new Set(Object.values(routes).flatMap(route => typeof route === 'string' ? [] : Object.keys(route)))] })
    let highlighted: HTMLElement | undefined
    let previousOutline = ''
    let highlightColor = '#3b82f6'
    const clearHighlight = () => {
      if (highlighted) highlighted.style.outline = previousOutline
      highlighted = undefined
    }
    const highlight = (element: HTMLElement | null) => {
      if (highlighted === element) return
      clearHighlight()
      if (!element) return
      highlighted = element
      previousOutline = element.style.outline
      element.style.outline = `2px solid ${highlightColor}`
    }
    const textNodes = new Map<string, Text[]>()
    const localWrites = new WeakMap<Text, string>()
    const fieldKey = (model: string, id: string, field: string) => JSON.stringify([model, id, field])
    const writeText = (node: Text, text: string) => {
      if (node.data === text) return
      localWrites.set(node, text)
      node.data = text
    }
    // Include sources in streamed content and cached layouts as they become visible.
    const reportDocuments = () => {
      const documents = new Map<string, PageDocument>()
      for (const batch of providers.values()) {
        for (const item of batch) documents.set(JSON.stringify([item.model, item.documentId]), item)
      }
      textNodes.clear()
      const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (nodes.nextNode()) {
        if (nodes.currentNode.parentElement?.closest('script,style,noscript')) continue
        const node = nodes.currentNode as Text
        const source = decodeSource(node.data)
        if (!source) continue
        const { model, documentId, field } = source
        const id = fieldKey(model, documentId, field)
        const matches = textNodes.get(id) ?? []
        matches.push(node)
        textNodes.set(id, matches)
        // A refresh for an earlier save may arrive while the editor is still typing.
        const pending = pendingText.current.get(id)
        if (pending !== undefined && node.data !== localWrites.get(node)) {
          if (node.data === pending) pendingText.current.delete(id)
          else writeText(node, pending)
        }
        documents.set(JSON.stringify([model, documentId]), { model, documentId })
      }
      send({ type: 'documents', url: location.href, documents: [...documents.values()] })
    }
    let pendingReport = 0
    const scheduleReport = () => {
      if (!pendingReport) pendingReport = requestAnimationFrame(() => { pendingReport = 0; reportDocuments() })
    }
    const observer = new MutationObserver(records => {
      if (records.some(record => record.type !== 'characterData' ||
        localWrites.get(record.target as Text) !== record.target.nodeValue)) scheduleReport()
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    let pageUrl = location.href
    const navigate = () => {
      if (pageUrl !== location.href) {
        pageUrl = location.href
        pendingText.current.clear()
        textNodes.clear()
      }
      clearHighlight()
      scheduleReport()
      const url = window.location.href
      send({ type: 'navigate', url, ...recognizePresentationUrl(routes, url, value.locale) })
    }
    navigate()
    const refresh = () => {
      const active = document.activeElement
      const editing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement || (active instanceof HTMLElement && active.isContentEditable)
      if (editing || composing.current) { pendingRefresh.current = true; return }
      pendingRefresh.current = false
      router.refresh()
    }
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== dashboardOrigin || event.source !== window.parent || !event.data || typeof event.data !== 'object') return
      const message = event.data as Record<string, unknown>
      if (message.type === 'highlight-field' && value.mode === 'live') {
        const { model, documentId, field } = message
        if (field === null) clearHighlight()
        else if (typeof model === 'string' && typeof documentId === 'string' && typeof field === 'string') {
          const matches = textNodes.get(fieldKey(model, documentId, field))
          const selected = matches?.find(node => highlighted?.contains(node)) ?? matches?.[0]
          const element = selected?.parentElement
          highlight(element ?? null)
          if (element && message.reveal === true) {
            const rect = element.getBoundingClientRect()
            if (rect.top < 0 || rect.bottom > window.innerHeight) {
              const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
              element.scrollIntoView({ behavior, block: 'center', inline: 'nearest' })
            }
          }
        }
      }
      if (message.type === 'highlight-color' && typeof message.color === 'string' && CSS.supports('color', message.color)) {
        highlightColor = message.color
        if (highlighted) highlighted.style.outlineColor = highlightColor
      }
      if (message.type === 'perspective-changed') edit = message.mode !== 'preview'
      if (message.type === 'preview-text' && value.mode === 'live' && value.perspective !== 'published') {
        const { model, documentId, field, value: text } = message
        if (typeof model !== 'string' || typeof documentId !== 'string' || typeof field !== 'string' || typeof text !== 'string') return
        const id = fieldKey(model, documentId, field)
        const matches = textNodes.get(id)
        if (!matches) return
        // Keep the source marker even when the editor clears the input.
        const encoded = encodeSource(text || '\u200b', { model, documentId, field })
        if (message.settled === true) pendingText.current.delete(id)
        else pendingText.current.set(id, encoded)
        for (const node of matches) writeText(node, encoded)
      }
      if (message.type === 'document-changed' && typeof message.model === 'string' && typeof message.documentId === 'string') refresh()
    }
    const onClick = (event: MouseEvent) => {
      const target = event.target
      if (!edit || !(target instanceof Element) || target.closest('a[href]')) return
      let element: Element | null = target
      while (element && element !== document.body) {
        if (element.children.length > 1) break
        const source = decodeSource(element.textContent ?? '')
        if (source) {
          event.preventDefault()
          highlight(element instanceof HTMLElement ? element : null)
          send({ type: 'focus-field', ...source })
          return
        }
        element = element.parentElement
      }
      clearHighlight()
    }
    const pushState = history.pushState.bind(history)
    const replaceState = history.replaceState.bind(history)
    history.pushState = ((...args: Parameters<History['pushState']>) => { pushState(...args); navigate() }) as History['pushState']
    history.replaceState = ((...args: Parameters<History['replaceState']>) => { replaceState(...args); navigate() }) as History['replaceState']
    const onBlur = () => { if (pendingRefresh.current) queueMicrotask(refresh) }
    let lastRefresh = Date.now()
    const refreshSession = () => {
      if (value.mode !== 'live' || Date.now() - lastRefresh < 10 * 60 * 1000) return
      lastRefresh = Date.now()
      const body = new URLSearchParams({ action: 'refresh' })
      void fetch('/api/presentation', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, cache: 'no-store' }).catch(() => undefined)
    }
    const onCompositionStart = () => { composing.current = true }
    const onCompositionEnd = () => { composing.current = false; if (pendingRefresh.current) queueMicrotask(refresh) }
    window.addEventListener('popstate', navigate)
    window.addEventListener('message', onMessage)
    document.addEventListener('click', onClick, true)
    document.addEventListener('focusout', onBlur, true)
    document.addEventListener('compositionstart', onCompositionStart, true)
    document.addEventListener('pointerdown', refreshSession, true)
    document.addEventListener('keydown', refreshSession, true)
    document.addEventListener('compositionend', onCompositionEnd, true)
    const dispose = () => {
      observer.disconnect()
      cancelAnimationFrame(pendingReport)
      clearHighlight()
      history.pushState = pushState
      history.replaceState = replaceState
      window.removeEventListener('popstate', navigate)
      window.removeEventListener('message', onMessage)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('focusout', onBlur, true)
      document.removeEventListener('compositionstart', onCompositionStart, true)
      document.removeEventListener('pointerdown', refreshSession, true)
      document.removeEventListener('keydown', refreshSession, true)
      document.removeEventListener('compositionend', onCompositionEnd, true)
    }
    const runtime = { key, providers, scheduleReport, dispose }
    activeRuntime = runtime
    return subscribe(runtime, queried ?? [])
  }, [value, dashboardOrigin, routes, router, queried])
  return <Context.Provider value={value}><Fragment>{children}</Fragment></Context.Provider>
}
export function usePresentation(): PresentationContext {
  return useContext(Context)
}
