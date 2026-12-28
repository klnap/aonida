import { createContext, useContext, useLayoutEffect, useMemo } from 'react'
import type { PropsWithChildren } from 'react'
import { useTranslation } from 'react-i18next'
import { resolveDashboardText } from 'aonida/models/i18n'
import type { LocalizedDashboardText } from 'aonida/models/i18n'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import { useDashboardBranding, useDashboardPortalContainer } from './branding.js'

export interface DashboardMetadata {
  readonly title?: {
    readonly default?: LocalizedDashboardText
    readonly template?: LocalizedDashboardText
    readonly override?: LocalizedDashboardText
  }
  readonly description?: LocalizedDashboardText
  readonly favicon?: string
  readonly themeColor?: { readonly light: string; readonly dark: string }
}

export interface PageMetadata {
  readonly title?: LocalizedDashboardText | { readonly override: LocalizedDashboardText } | (() => string)
}

export function formatDashboardTitle(
  name: string, language: string, fallback: string, metadata?: DashboardMetadata,
  view?: string, page?: PageMetadata,
) {
  const title = page?.title
  const replacement = typeof title === 'object' && 'override' in title
  const exact = resolveDashboardText(replacement ? title.override : metadata?.title?.override, language)
  if (exact) return exact
  const resolved = typeof title === 'function' ? title() : replacement ? undefined : resolveDashboardText(title, language)
  const label = resolved || view || resolveDashboardText(metadata?.title?.default, language) || fallback
  const template = resolveDashboardText(metadata?.title?.template, language) || '{title} | {name}'
  return template.replace(/\{(title|name)\}/g, (_, key) => key === 'title' ? label : name)
}

export function modelViewTitle(model: DashboardModel, view: 'list' | 'detail' | 'create',
  language: string, data?: Readonly<Record<string, unknown>>) {
  const template = resolveDashboardText(model.admin?.views?.[view]?.metadata.title, language)
  if (!template) return
  let incomplete = false
  const title = template.replace(/\{data\.([^{}]+)\}/g, (_, name: string) => {
    const field = model.fields.find(item => item.name === name)
    const value = data && Object.hasOwn(data, name) ? data[name] : undefined
    if (view === 'detail' && field && !field.sensitive && !field.encrypted &&
      (typeof value === 'string' || typeof value === 'number') && String(value).trim()) return String(value)
    incomplete = true
    return ''
  })
  return incomplete ? undefined : title
}

type TitleScope = 'route' | 'page'
const Titles = createContext<((scope: TitleScope, view?: string, page?: PageMetadata) => () => void) | null>(null)

export function createTitleWriter(write: (title: string) => void, fallback: string) {
  const values = new Map<symbol, { scope: TitleScope; title: string }>()
  const update = () => {
    const entries = [...values.values()]
    write(entries.reverse().find(item => item.scope === 'page')?.title ?? entries[0]?.title ?? fallback)
  }
  return (scope: TitleScope, title: string) => {
    const id = Symbol()
    values.set(id, { scope, title })
    update()
    return () => { values.delete(id); update() }
  }
}

function installHead(metadata: DashboardMetadata | undefined, language: string, themeRoot?: HTMLElement | null) {
  const cleanup: (() => void)[] = []
  function set(name: string, content: string) {
    const icon = name === 'icon'
    const selector = icon ? 'link[rel="icon"]' : `meta[name="${name}"]`
    const existing = document.head.querySelector(selector)
    const node = existing ?? document.createElement(icon ? 'link' : 'meta')
    const attribute = icon ? 'href' : 'content'
    const previous = node.getAttribute(attribute)
    if (!existing) {
      node.setAttribute(icon ? 'rel' : 'name', name)
      document.head.append(node)
    }
    node.setAttribute(attribute, content)
    cleanup.push(() => {
      if (!existing) node.remove()
      else if (previous === null) node.removeAttribute(attribute)
      else node.setAttribute(attribute, previous)
    })
    return node
  }
  set('robots', 'noindex, nofollow')
  const description = resolveDashboardText(metadata?.description, language)
  if (description) set('description', description)
  if (metadata?.favicon && URL.canParse(metadata.favicon, document.baseURI)) {
    const url = new URL(metadata.favicon, document.baseURI)
    if (url.origin === location.origin && /^https?:$/.test(url.protocol)) set('icon', url.href)
  }
  const colors = metadata?.themeColor
  if (colors) {
    const root = themeRoot ?? document.documentElement
    const color = () => root.dataset.mode === 'dark' || root.classList.contains('dark') ? colors.dark : colors.light
    const tag = set('theme-color', color())
    const observer = new MutationObserver(() => tag.setAttribute('content', color()))
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-mode'] })
    cleanup.push(() => observer.disconnect())
  }
  return () => { for (const dispose of cleanup) dispose() }
}

export function MetadataProvider({ metadata, enabled, children }: PropsWithChildren<{
  metadata?: DashboardMetadata | undefined; enabled: boolean
}>) {
  const { t, i18n } = useTranslation('dashboard')
  const { name } = useDashboardBranding()
  const themeRoot = useDashboardPortalContainer()
  const language = i18n.language
  const fallback = t('navigation.dashboard')
  const manager = useMemo(() => {
    const format = (view?: string, page?: PageMetadata) => formatDashboardTitle(name, language, fallback, metadata, view, page)
    const write = createTitleWriter(title => { document.title = title }, format())
    return (scope: TitleScope, view?: string, page?: PageMetadata) => write(scope, format(view, page))
  }, [name, language, fallback, metadata])
  useLayoutEffect(() => {
    if (enabled) return installHead(metadata, language, themeRoot)
  }, [enabled, metadata, language, themeRoot])
  return <Titles.Provider value={enabled ? manager : null}>{children}</Titles.Provider>
}

export function useDashboardTitle(view: string | undefined, enabled: boolean) {
  const register = useContext(Titles)
  useLayoutEffect(() => enabled ? register?.('route', view) : undefined, [enabled, register, view])
}

export function usePageMetadata(title?: string, metadata?: PageMetadata) {
  const register = useContext(Titles)
  const resolved = typeof metadata?.title === 'function' ? metadata.title() : metadata?.title
  useLayoutEffect(() => title || resolved ? register?.('page', title, resolved ? { title: resolved } : undefined) : undefined,
    [register, title, resolved])
}
