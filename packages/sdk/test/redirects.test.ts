import { describe, expect, it } from 'vite-plus/test'
import { createRedirectTransport } from '../src/transport.js'

describe('scoped redirect SDK lookup', () => {
  it('sends an explicit scope and preserves the exact path query', async () => {
    let requestUrl = ''
    const resolve = createRedirectTransport({ url: 'https://cms.example', fetch: async input => {
      requestUrl = String(input)
      return Response.json({ destinationPath: '/guide/start#top', statusCode: 301 })
    } })
    expect(await resolve({ scope: 'guide', path: '/getting-started?b=2&a=1&a=' })).toEqual({ destinationPath: '/guide/start#top', statusCode: 301 })
    const url = new URL(requestUrl)
    expect(url.searchParams.get('scope')).toBe('guide')
    expect(url.searchParams.get('path')).toBe('/getting-started?b=2&a=1&a=')
  })

  it('keeps the legacy string form pinned to the default scope without cross-scope fallback', async () => {
    let requestUrl = ''
    const resolve = createRedirectTransport({ url: 'https://cms.example', fetch: async input => {
      requestUrl = String(input)
      return Response.json(null)
    } })
    expect(await resolve('/about')).toBeNull()
    const url = new URL(requestUrl)
    expect(url.searchParams.get('path')).toBe('/about')
    expect(url.searchParams.has('scope')).toBe(false)
  })
})

it('isolates per-request redirect headers and preserves cancellation and content negotiation', async () => {
  const controller = new AbortController()
  const seen: (string | null)[] = []
  const resolve = createRedirectTransport({
    url: 'https://cms.example', headers: { 'X-Locale': 'en' },
    fetch: async (_url, init) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('accept')).toBe('application/json, application/problem+json')
      expect(init?.redirect).toBe('error')
      if (!seen.length) expect(init?.signal).toBe(controller.signal)
      seen.push(headers.get('x-locale'))
      return Response.json({ destinationPath: '/news', statusCode: 302 })
    },
  })
  expect(await resolve('/blog', { headers: { 'x-locale': 'pl', Accept: '*/*' }, signal: controller.signal })).toEqual({ destinationPath: '/news', statusCode: 302 })
  await resolve('/blog')
  expect(seen).toEqual(['pl','en'])
})
