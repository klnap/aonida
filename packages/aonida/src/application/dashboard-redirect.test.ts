import { expect, test } from 'vite-plus/test'
import { dashboardRedirect } from './dashboard-redirect.js'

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
