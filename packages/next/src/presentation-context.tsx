'use client'

import { createContext, Fragment, useContext, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import type { PresentationContext } from './index.js'
import { decodeSource } from 'aonida/presentation-stega'

const Context = createContext<PresentationContext>({ perspective: 'published' })
let activeRuntime: { key: string; refs: number; dispose: () => void } | undefined
export function PresentationProvider({ value, dashboardOrigin, routes, children }: { value: PresentationContext; dashboardOrigin?: string; routes: Readonly<Record<string, string | Readonly<Record<string, string>>>>; children: ReactNode }) {
  const router = useRouter()
  const composing = useRef(false)
  const pendingRefresh = useRef(false)
  useEffect(() => {
    if (!value.mode || !dashboardOrigin) return
    const key = `${dashboardOrigin}:${value.model ?? ''}:${value.documentId ?? ''}:${value.mode}`
    const existing = activeRuntime
    if (existing?.key === key) {
      existing.refs += 1
      return () => { if (--existing.refs === 0) { existing.dispose(); if (activeRuntime === existing) activeRuntime = undefined } }
    }
    if (existing) { existing.dispose(); existing.refs = 0; activeRuntime = undefined }
    const send = (message: Record<string, unknown>) => window.parent.postMessage(message, dashboardOrigin)
    let edit = true
    send({ type: 'ready', models: Object.keys(routes),
      locales: [...new Set(Object.values(routes).flatMap(route => typeof route === 'string' ? [] : Object.keys(route)))] })
    const navigate = () => {
      const pathname = window.location.pathname.split('/').slice(1)
      for (const [model, route] of Object.entries(routes)) {
        const template = typeof route === 'string' ? route : route[value.locale ?? ''] ?? Object.values(route)[0]
        if (!template) continue
        const parts = template.split('/').slice(1)
        if (parts.length !== pathname.length) continue
        const params: Record<string, string> = {}
        let match = true
        for (let index = 0; index < parts.length; index += 1) {
          const part = parts[index] ?? ''
          const actual = pathname[index] ?? ''
          const parameter = /^\[([^\]]+)\]$/.exec(part)
          if (parameter) { try { params[parameter[1] ?? ''] = decodeURIComponent(actual) } catch { match = false; break } }
          else if (part !== actual) { match = false; break }
        }
        if (match) { send({ type: 'navigate', url: window.location.href, model, params }); return }
      }
      send({ type: 'navigate', url: window.location.href })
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
      if (message.type === 'perspective-changed') edit = message.mode !== 'preview'
      if (message.type === 'document-changed' && message.model === value.model && message.documentId === value.documentId) refresh()
    }
    const onClick = (event: MouseEvent) => {
      const target = event.target
      if (!edit || !(target instanceof Element)) return
      let element: Element | null = target
      while (element && element !== document.body) {
        if (element.children.length > 1) break
        const source = decodeSource(element.textContent ?? '')
        if (source) {
          event.preventDefault()
          send({ type: 'focus-field', ...source })
          return
        }
        element = element.parentElement
      }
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
    const runtime = { key, refs: 1, dispose }
    activeRuntime = runtime
    return () => { if (--runtime.refs === 0) { runtime.dispose(); if (activeRuntime === runtime) activeRuntime = undefined } }
  }, [value, dashboardOrigin, routes, router])
  return <Context.Provider value={value}><Fragment>{children}</Fragment></Context.Provider>
}
export function usePresentation(): PresentationContext {
  return useContext(Context)
}
