import { Hono } from 'hono'
import { expect, test } from 'vite-plus/test'
import { atApiPath } from './route-prefix.js'

test('remaps only configured API paths and preserves method, query, headers and body', async () => {
  const canonical = new Hono()
  canonical.all('/api/admin/management/v1/operations/:name', async (context) => {
    return context.json({
      path: context.req.path,
      query: context.req.query('view'),
      method: context.req.method,
      authorization: context.req.header('authorization'),
      body: await context.req.text(),
    })
  })
  canonical.get('/api/content/v1/query', (context) => context.json({ kind: 'content' }))
  canonical.get('/api/content/v1/media/assets/:id', (context) =>
    context.json({ kind: 'media', id: context.req.param('id') }),
  )
  canonical.get('/health/ready', (context) => context.text('ready'))
  canonical.get('/studio/editor', (context) => context.text('dashboard'))
  const mounted = atApiPath(canonical, '/backend/')
  const request = await mounted.request(
    '/backend/admin/management/v1/operations/example?view=full',
    {
      method: 'POST',
      headers: { authorization: 'Bearer fixture', 'content-type': 'text/plain' },
      body: 'payload',
    },
  )
  expect(request.status).toBe(200)
  await expect(request.json()).resolves.toEqual({
    path: '/api/admin/management/v1/operations/example',
    query: 'full',
    method: 'POST',
    authorization: 'Bearer fixture',
    body: 'payload',
  })
  expect(
    (await mounted.request('/backend-old/admin/management/v1/operations/example')).status,
  ).toBe(404)
  expect((await mounted.request('/api/admin/management/v1/operations/example')).status).toBe(404)
  expect((await mounted.request('/%61pi/content/v1/query')).status).toBe(404)
  await expect((await mounted.request('/health/ready')).text()).resolves.toBe('ready')
  await expect((await mounted.request('/studio/editor')).text()).resolves.toBe('dashboard')
})

test('the existing default mounts the original router without rewriting', async () => {
  const canonical = new Hono()
  canonical.get('/api/content/v1/query', (context) => context.json({ path: context.req.path }))
  const mounted = atApiPath(canonical, '/api')
  await expect((await mounted.request('/api/content/v1/query')).json()).resolves.toEqual({
    path: '/api/content/v1/query',
  })
})
