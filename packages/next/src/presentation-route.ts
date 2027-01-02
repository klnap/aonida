import { NextResponse } from 'next/server'
import { cookies, draftMode } from 'next/headers'
import { exchange, keys, refreshLive, signCheck } from 'aonida/presentation-protocol'
import type { PresentationConfig, PresentationRoute } from './index.js'

const registryName = '__aonidaPresentation'
type Claims = { mode: 'live' | 'share' | 'published'; model: string; documentId: string; locale: string; params: Record<string, string>; jti: string; exp: number }
type Registry = { config?: PresentationConfig; consumed: Set<string>; revoked: Set<string> }
type GlobalRegistry = typeof globalThis & { [registryName]?: Registry }
function getRegistry() { return (globalThis as GlobalRegistry)[registryName] }
function requestOrigin(request: Request) {
  const protocol = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? new URL(request.url).protocol.replace(':', '')
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ?? request.headers.get('host') ?? new URL(request.url).host
  return new URL(`${protocol}://${host}`)
}
function response(status = 403) {
  return new NextResponse('Invalid Presentation token', { status, headers: { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store' } })
}
const cookieName = 'aonida-presentation'
const attempts = new Map<string, { started: number; count: number }>()
function rateLimited(request: Request, now: number) {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const key = forwarded || request.headers.get('x-real-ip') || 'unknown'
  if (attempts.size >= 4096) {
    for (const [address, value] of attempts) if (now - value.started >= 60) attempts.delete(address)
    if (attempts.size >= 4096 && !attempts.has(key)) return true
  }
  let entry = attempts.get(key)
  if (!entry || now - entry.started >= 60) { entry = { started: now, count: 0 }; attempts.set(key, entry) }
  entry.count += 1
  return entry.count > 60
}
function routePath(route: PresentationRoute | undefined, locale: string, params: Record<string, string>) {
  const template = typeof route === 'string' ? route : route?.[locale] ?? route?.en ?? Object.values(route ?? {})[0] ?? '/'
  let missing = false
  const path = template.replace(/\[([^\]]+)\]/g, (_match, name: string) => {
    const value = params[name]
    if (typeof value !== 'string' || value.length === 0 || value === '.' || value === '..') { missing = true; return '' }
    return encodeURIComponent(value)
  })
  return { path: missing || !route ? `/${encodeURIComponent(locale)}` : path, missing }
}

export async function POST(request: Request) {
  const state = getRegistry()
  const config = state?.config
  if (!state || !config) return response(500)
  const now = Math.floor(Date.now() / 1000)
  if (rateLimited(request, now)) return response(429)
  const origin = request.headers.get('origin')
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return response()
  const reader = request.body?.getReader()
  if (!reader) return response()
  const decoder = new TextDecoder()
  let raw = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if ((size += value.length) > 32768) { await reader.cancel(); return response() }
    raw += decoder.decode(value, { stream: true })
  }
  const form = new URLSearchParams(raw + decoder.decode())
  if (form?.get('action') === 'refresh') {
    if (!origin || origin !== requestOrigin(request).origin) return response()
    const cookieStore = await cookies()
    const refreshed = await refreshLive(cookieStore.get(cookieName)?.value ?? '', keys(config.secret), { aud: requestOrigin(request).origin }, now, async claims => {
      const body = JSON.stringify({ jti: claims.jti, action: 'active' })
      try {
        const check = await fetch(new URL('/api/presentation/check', claims.iss), { method: 'POST', headers: { 'content-type': 'application/json', 'x-aonida-signature': signCheck(keys(config.secret)[0], body) }, body, cache: 'no-store' })
        return check.ok && (await check.json() as { ok?: boolean }).ok === true
      } catch { return false }
    })
    if (!refreshed) return response()
    const reply = new NextResponse(null, { status: 204, headers: { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store' } })
    reply.cookies.set(cookieName, refreshed, { httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 3600 })
    return reply
  }
  const token = form?.get('token')
  const password = form?.get('password')
  if (typeof token !== 'string' || token.length > 16384) return response()
  const result = await exchange(token, keys(config.secret), {
    aud: requestOrigin(request).origin,
  }, now, async claims => {
    const typed = claims as Claims
    if (origin && origin !== 'null' && origin !== claims.iss) return false
    if (state.revoked.has(typed.jti)) return false
    const body = JSON.stringify({ jti: typed.jti, action: 'consume', ...(typeof password === 'string' ? { password } : {}) })
    try {
      const check = await fetch(new URL('/api/presentation/check', claims.iss), {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-aonida-signature': signCheck(keys(config.secret)[0], body) }, body, cache: 'no-store',
      })
      return check.ok && (await check.json() as { ok?: boolean }).ok === true
    } catch { return false }
  })
  if (!result) return response()
  const claims = result.claims as Claims
  const modelRoute = config.models[claims.model]
  if (!modelRoute) console.warn('Presentation model has no frontend route', { model: claims.model })
  const route = routePath(modelRoute, claims.locale, claims.params)
  const base = requestOrigin(request)
  const target = new URL(form.get('site') === '1' && claims.mode === 'live' ? '/' : route.path, base)
  if (target.origin !== base.origin) return response()
  const reply = NextResponse.redirect(target, { status: 303 })
  reply.headers.set('Referrer-Policy', 'no-referrer')
  reply.headers.set('Cache-Control', 'private, no-store')
  if (result.cookie) {
    const draft = await draftMode()
    draft.enable()
    reply.cookies.set(cookieName, result.cookie, {
      httpOnly: true, secure: true, sameSite: 'none', path: '/',
      maxAge: claims.mode === 'share' ? Math.max(0, claims.exp - now) : 3600,
    })
  } else if (claims.mode === 'published') {
    const draft = await draftMode()
    draft.disable()
    reply.cookies.set(cookieName, '', { httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 0 })
  }
  if (route.missing) reply.headers.set('X-Aonida-Presentation-Warning', 'missing-route-parameter')
  return reply
}
