import { describe, expect, it } from 'vite-plus/test'
import { createContentRequestHandler } from './content-http.js'
import type { ContentAPI } from '@aonida/modules/content'

describe('Content API redirect scope selection', () => {
  it('forwards only the requested scope and path, with omitted scope reserved for default', async () => {
    const calls: unknown[] = []
    const content = {
      query: async () => null,
      resolveRedirect: async (input: unknown) => { calls.push(input); return { destinationPath: '/target', statusCode: 302 as const } },
    } as unknown as ContentAPI
    const handler = createContentRequestHandler(content)
    const scoped = await handler(new Request('https://cms.example/api/content/v1/redirects?scope=guide&path=%2Fstart%3Fx%3D1'))
    expect(scoped.status).toBe(200)
    expect(await scoped.json()).toEqual({ destinationPath: '/target', statusCode: 302 })
    expect(calls[0]).toEqual({ scope: 'guide', path: '/start?x=1' })
    const legacy = await handler(new Request('https://cms.example/api/content/v1/redirects?path=%2Fabout'))
    expect(legacy.status).toBe(200)
    expect(calls[1]).toBe('/about')
  })

  it('rejects duplicate or unknown lookup parameters rather than selecting a fallback', async () => {
    const handler = createContentRequestHandler({ query: async () => null, resolveRedirect: async () => null } as unknown as ContentAPI)
    const duplicate = await handler(new Request('https://cms.example/api/content/v1/redirects?scope=guide&scope=website&path=%2Fabout'))
    const extra = await handler(new Request('https://cms.example/api/content/v1/redirects?scope=guide&path=%2Fabout&host=guide.example'))
    expect(duplicate.status).toBe(400)
    expect(extra.status).toBe(400)
  })
})

it('correlates Problem Details without serializing an unexpected exception', async () => {
  const handler = createContentRequestHandler({
    query: async () => null, resolveRedirect: async () => { throw new Error('private SQL') },
  } as unknown as ContentAPI)
  const response = await handler(new Request('https://cms.example/api/content/v1/redirects?path=%2Fabout'), 'request-1')
  expect(response.status).toBe(500)
  expect(response.headers.get('x-request-id')).toBe('request-1')
  const problem = await response.json()
  expect(problem).toMatchObject({ type: 'urn:aonida:problem:internal-error', code: 'INTERNAL_ERROR', requestId: 'request-1' })
  expect(JSON.stringify(problem)).not.toContain('private')
})
