import { describe, expect, test } from 'bun:test'
import { PermissionRegistry, corePermissions } from './permissions.js'
import { permissions } from './authorization.js'

describe('PermissionRegistry', () => {
  test('projects every existing server permission exactly once', () => {
    expect(corePermissions.map(permission => permission.id)).toEqual(permissions)
  })

  test('combines core and module metadata without granting capabilities', () => {
    const registry = new PermissionRegistry([{ id: 'assets', permissions: [
      { id: 'assets:process', resource: 'assets', action: 'process', label: { en: 'Process assets', pl: 'Przetwarzaj zasoby' }, group: 'assets' },
    ] }])

    expect(registry.has('documents:read')).toBe(true)
    expect(registry.get('assets:process')).toEqual({
      id: 'assets:process', resource: 'assets', action: 'process',
      label: { en: 'Process assets', pl: 'Przetwarzaj zasoby' }, group: 'assets',
    })
    expect(registry.has('assets:delete')).toBe(false)
    expect(registry.all()).toHaveLength(18)
  })

  test('rejects duplicate or malformed contributed identities', () => {
    expect(() => new PermissionRegistry([{ id: 'assets', permissions: [
      { id: 'documents:read', resource: 'documents', action: 'read', label: 'Read', group: 'assets' },
    ] }])).toThrow('already registered')

    expect(() => new PermissionRegistry([{ id: 'assets', permissions: [
      { id: 'assets:delete', resource: 'assets', action: 'write', label: 'Delete', group: 'assets' },
    ] }])).toThrow('invalid permission')
  })

  test('generates model and nested field capabilities only from registered schema', () => {
    const registry = new PermissionRegistry([], [{ id: 'posts', publishing: true, fields: [
      { name: 'title', type: 'text' },
      { name: 'author', type: 'group', fields: [{ name: 'displayName', type: 'text' }] },
    ] }])

    expect(registry.has('model.posts:read')).toBe(true)
    expect(registry.has('model.posts:publish')).toBe(true)
    expect(registry.has('field.posts.title:write')).toBe(true)
    expect(registry.has('field.posts.author.displayname:read')).toBe(true)
    expect(registry.has('model.unknown:read')).toBe(false)
  })

  test('returns copies so callers cannot mutate canonical metadata', () => {
    const registry = new PermissionRegistry([{ id: 'assets', permissions: [
      { id: 'assets:read', resource: 'assets', action: 'read', label: 'Read assets', group: 'assets' },
    ] }])
    const definition = registry.get('assets:read')!
    ;(definition as { label: string }).label = 'Changed'
    expect(registry.get('assets:read')?.label).toBe('Read assets')
  })
})
