import { describe, expect, it } from 'vite-plus/test'
import { PermissionRegistry } from '../auth/permissions.js'
import { redirectsModule } from './module.js'

describe('optional permission registration', () => {
  it('registers Redirects permissions only with the module', () => {
    expect(new PermissionRegistry().has('redirects:read')).toBe(false)
    const active = new PermissionRegistry([redirectsModule()])
    expect(active.has('redirects:read')).toBe(true)
    expect(active.has('redirects:resolve')).toBe(true)
    expect(active.has('redirects:scopes-delete')).toBe(true)
  })
})
