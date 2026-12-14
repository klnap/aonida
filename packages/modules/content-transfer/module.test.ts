import { describe, expect, test } from 'vite-plus/test'
import { PermissionRegistry, corePermissions } from '../auth/permissions.js'
import { permissions } from '../auth/authorization.js'
import { importExportModule } from './module.js'

describe('PermissionRegistry', () => {
  test('projects every existing server permission exactly once', () => {
    const optional = permissions.filter(permission => permission.startsWith('transfer:') || permission.startsWith('redirects:'))
    expect(corePermissions.map(permission => permission.id)).toEqual(permissions.filter(permission => !optional.includes(permission)))
    expect(new PermissionRegistry([importExportModule]).ownerOf('transfer:export')).toBe('content-transfer')
    expect(new PermissionRegistry().has('transfer:export')).toBe(false)
  })
})
