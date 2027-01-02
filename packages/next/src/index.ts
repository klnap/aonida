import { AsyncLocalStorage } from 'node:async_hooks'
import { createElement, Fragment as ReactFragment, Suspense } from 'react'
import { PresentationProvider } from './presentation-context.js'

import type { ReactNode } from 'react'
import { cookies, draftMode, headers } from 'next/headers'
import { keys, readSession, signCheck } from 'aonida/presentation-protocol'

export type PresentationPerspective = 'published' | 'draft' | { release: string } | { at: string }
export type PresentationRoute = string | Readonly<Record<string, string>>
export interface PresentationConfig {
  secret: string | readonly [string, string]
  models: Readonly<Record<string, PresentationRoute>>
}
export interface PresentationContext {
  perspective: PresentationPerspective
  locale?: string
  model?: string
  documentId?: string
  mode?: 'live' | 'share'
}

const sessionCookie = 'aonida-presentation'
const root = globalThis as typeof globalThis & { __aonidaContext?: AsyncLocalStorage<PresentationContext> }
const context = root.__aonidaContext ??= new AsyncLocalStorage<PresentationContext>()
export function usePresentation(): PresentationContext {
  return context.getStore() ?? { perspective: 'published' }
}
const registryKey = '__aonidaPresentation'
type Registry = { config?: PresentationConfig; consumed: Set<string>; revoked: Set<string> }
type RegistryGlobal = typeof globalThis & { [registryKey]?: Registry; __aonidaResolvePresentation?: () => Promise<PresentationContext> }
function registry(): Registry {
  const root = globalThis as RegistryGlobal
  return root[registryKey] ??= { consumed: new Set(), revoked: new Set() }
}

function parseTemplate(template: string) {
  if (!template.startsWith('/') || template.startsWith('//') || template.includes('\\') || /[\u0000-\u001f]/.test(template)) throw new Error('Presentation routes must be safe absolute paths')
  const names = [...template.matchAll(/\[([^\]]*)\]/g)].map(match => match[1])
  if (names.some(name => !name || !/^[A-Za-z0-9_]+$/.test(name)) || new Set(names).size !== names.length) throw new Error('Presentation route has an invalid parameter')
  if (/[?#]/.test(template) || template.split('/').some(part => part === '.' || part === '..' || /[\[\]]/.test(part) && !/^\[\w+\]$/.test(part))) throw new Error('Presentation route has an invalid parameter')
  return { names, segments: template.split('/').slice(1) }
}

export function presentation(config: PresentationConfig): PresentationConfig {
  if (typeof config.secret !== 'string' && !Array.isArray(config.secret)) throw new Error('Presentation secret is required')
  const secrets = typeof config.secret === 'string' ? [config.secret] : config.secret
  if (!secrets.length || secrets.length > 2 || secrets.some(secret => typeof secret !== 'string' || secret.length < 24)) throw new Error('Presentation secrets must contain at least 24 characters')
  if (!config.models || typeof config.models !== 'object' || Array.isArray(config.models)) throw new Error('Presentation models are required')
  const templates: { model: string; locale: string | undefined; segments: string[] }[] = []
  for (const [model, route] of Object.entries(config.models)) {
    if (!model) throw new Error('Presentation model names cannot be empty')
    if (!route || Array.isArray(route) || !['object', 'string'].includes(typeof route)) throw new Error('Invalid Presentation route')
    const entries = typeof route === 'string' ? [[undefined, route] as const] : Object.entries(route)
    if (entries.length === 0) throw new Error(`Presentation route map for ${model} cannot be empty`)
    for (const [locale, value] of entries) {
      if (locale === '' || typeof value !== 'string') throw new Error('Invalid Presentation route')
      const { segments } = parseTemplate(value)
      const collision = templates.find(existing => existing.model !== model && existing.segments.length === segments.length && existing.segments.every((segment, index) => segment.startsWith('[') || segments[index]?.startsWith('[') || segment === segments[index]))
      if (collision) throw new Error(`Ambiguous Presentation route ${value}`)
      templates.push({ model, locale, segments })
    }
  }
  registry().config = config
  ;(globalThis as RegistryGlobal).__aonidaResolvePresentation = resolvePresentation
  return config
}

export { recognizePresentationUrl } from './routes.js'

export async function resolvePresentation(): Promise<PresentationContext> {
  const current = context.getStore()
  if (current) return current
  const draft = await draftMode()
  return { perspective: draft.isEnabled ? 'draft' : 'published' }
}

type DynamicProps<P> = Omit<P, 'presentation' | 'params' | 'searchParams'> & {
  [K in keyof P as K extends 'params' | 'searchParams' ? K : never]: P[K] | Promise<P[K]>
}

export function withPresentation<P extends { presentation: PresentationContext }>(Component: (props: P) => ReactNode) {
  return function WrappedView(props: DynamicProps<P> & { params?: unknown; searchParams?: unknown }) {
    async function Inner() {
      const cookieStore = await cookies()
      const requestHeaders = await headers()
      const config = registry().config
      let value: PresentationContext = { perspective: 'published' }
      let dashboardOrigin: string | undefined
      const draft = await draftMode()
      if (config && draft.isEnabled) {
        const session = await readSession(cookieStore.get(sessionCookie)?.value ?? '', keys(config.secret), {
          aud: new URL(`${requestHeaders.get('x-forwarded-proto') ?? 'https'}://${requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? ''}`).origin,
        }, Math.floor(Date.now() / 1000), async claims => {
            if (registry().revoked.has(claims.jti)) return false
            const body = JSON.stringify({ jti: claims.jti, action: 'active' })
            try {
              const check = await fetch(new URL('/api/presentation/check', claims.iss), {
                method: 'POST', headers: { 'content-type': 'application/json', 'x-aonida-signature': signCheck(keys(config.secret)[0], body) }, body, cache: 'no-store',
              })
              return check.ok && (await check.json() as { ok?: boolean }).ok === true
            } catch { return false }
          })
        if (session) {
          dashboardOrigin = session.iss
          value = { perspective: session.perspective as PresentationPerspective, locale: session.locale,
            model: session.model, documentId: session.documentId, mode: session.mode }
        }
      }
      if (draft.isEnabled && !value.mode) return createElement('main', { role: 'alert' }, 'Presentation session expired. Open Presentation again from the Dashboard.')
      const params = await props.params
      const searchParams = await props.searchParams
      const documents = new Map<string, { model: string; documentId: string }>()
      // Keep the request-local collector out of serialized props and cache keys.
      if (value.mode === 'live') Object.defineProperty(value, 'reportDocument', {
        value: (model: string, documentId: string) => documents.set(JSON.stringify([model, documentId]), { model, documentId }),
      })
      return context.run(value, async () => {
        const rendered = Component({ ...props, params, searchParams, presentation: value } as unknown as P)
        if (!value.mode) return rendered
        if (value.mode === 'share') return createElement(PresentationProvider, { value, routes: {}, children: createElement(ReactFragment, null,
          createElement('meta', { name: 'referrer', content: 'no-referrer' }), rendered) })
        const content = await rendered
        return createElement(PresentationProvider, { value: { ...value }, documents: [...documents.values()], routes: config?.models ?? {}, ...(dashboardOrigin ? { dashboardOrigin } : {}), children: createElement(ReactFragment, null,
          createElement('meta', { key: 'referrer', name: 'referrer', content: 'no-referrer' }), content) })
      })
    }
    return createElement(Suspense, { fallback: null }, createElement(Inner))
  }
}

export type PresentationChildren = { children?: ReactNode }

export function Presentation({ children }: { children: (value: PresentationContext) => ReactNode }) {
  const View = withPresentation(({ presentation }) => children(presentation))
  return createElement(View, {})
}
