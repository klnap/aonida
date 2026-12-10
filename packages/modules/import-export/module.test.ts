import { describe, expect, test } from 'bun:test'
import { PermissionRegistry, corePermissions, permissions } from '@aonida/backend'
import { contentTransferModule } from './module.js'

describe('PermissionRegistry', () => {
  test('projects every existing server permission exactly once', () => {
    const optional = permissions.filter(permission => permission.startsWith('transfer:') || permission.startsWith('redirects:'))
    expect(corePermissions.map(permission => permission.id)).toEqual(permissions.filter(permission => !optional.includes(permission)))
    expect(new PermissionRegistry([contentTransferModule]).ownerOf('transfer:export')).toBe('content-transfer')
    expect(new PermissionRegistry().has('transfer:export')).toBe(false)
  })
})
