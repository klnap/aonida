import { expect, test } from 'vite-plus/test'
import { dashboardRedirect, developmentRoute } from './dashboard-redirect.js'

test('redirects the root and canonicalizes Dashboard pages while preserving the query', () => {
  expect(dashboardRedirect('/', '?locale=pl')).toEqual({ status: 302, location: '/dashboard?locale=pl' })
  expect(dashboardRedirect('/dashboard/articles///', '?stage=published')).toEqual({
    status: 308, location: '/dashboard/articles?stage=published',
  })
})

test.each(['/dashboard', '/api/admin/', '/dashboard/_assets/fonts/', '/dashboard/@vite/'])(
  'leaves canonical and non-page routes alone (%s)', pathname => {
    expect(dashboardRedirect(pathname, '')).toBeUndefined()
  },
)

test('custom prefixes canonicalize deep links without redirecting assets or adjacent applications', () => {
  const base = '/workspace/studio'
  expect(dashboardRedirect('/', '?lang=pl', base)).toEqual({ location: '/workspace/studio?lang=pl', status: 302 })
  expect(dashboardRedirect(base + '/article/17/', '?edit=1', base)).toEqual({
    location: base + '/article/17?edit=1', status: 308,
  })
  for (const other of ['/dashboard/', base + '-other/', base + '/_assets/icons/', base + '/@vite/']) {
    expect(dashboardRedirect(other, '', base)).toBeUndefined()
  }
})

test('development admits only Dashboard pages, assets and configured proxy segments', () => {
  const match = (path: string) => developmentRoute(path, '/studio', ['/backend', '/health', '/.well-known', '/mcp'])
  for (const path of ['/', '/studio', '/studio/article/create', '/studio/@vite/client', '/backend/auth/get-session', '/health/live', '/mcp'])
    expect(match(path)).toBe(true)
  for (const path of ['/studio-old', '/dashboard', '/api/admin', '/backend-old', '/healthcheck', '/mcp-other'])
    expect(match(path)).toBe(false)
})
