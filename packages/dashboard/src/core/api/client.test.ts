import { describe, expect, it } from 'bun:test'
import { DashboardClient } from './client.js'

describe('Dashboard Redirects management contract', () => {
  it('updates a redirect without sending a scope reassignment field', async () => {
    let requestBody: Record<string, unknown> | undefined
    const redirect = {
      id: 'redir_12345678901234567890123456', scopeId: 'scope-id', scopeKey: 'guide', scopeName: 'Guide',
      sourcePath: '/old', destinationPath: '/new', statusCode: 301, enabled: true, origin: 'manual',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    }
    const client = new DashboardClient('/api/admin', async (_url, init) => {
      requestBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return Response.json({ contractVersion: 1, redirect })
    })
    await client.updateRedirect(redirect.id, {
      sourcePath: '/old', destinationPath: '/new', statusCode: 301, enabled: true,
      expectedUpdatedAt: redirect.updatedAt,
    })
    expect(requestBody).toEqual({ sourcePath: '/old', destinationPath: '/new', statusCode: 301, enabled: true, expectedUpdatedAt: redirect.updatedAt })
    expect(requestBody).not.toHaveProperty('scopeKey')
  })
})
