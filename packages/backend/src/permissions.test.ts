import { describe, expect, test } from 'bun:test'
import { PermissionRegistry, corePermissions } from './permissions.js'
import { permissions } from './authorization.js'
import { contentTransferModule } from './content-transfer.js'
import { authorizeAccess } from './authorization.js'

describe('PermissionRegistry', () => {
  test('projects every existing server permission exactly once', () => {
    const optional = permissions.filter(permission => permission.startsWith('transfer:') || permission.startsWith('redirects:'))
    expect(corePermissions.map(permission => permission.id)).toEqual(permissions.filter(permission => !optional.includes(permission)))
    expect(new PermissionRegistry([contentTransferModule]).ownerOf('transfer:export')).toBe('content-transfer')
    expect(new PermissionRegistry().has('transfer:export')).toBe(false)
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
    expect(registry.all()).toHaveLength(corePermissions.length + 1)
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

describe('machine key authorization', () => {
  const key = { type: 'machine' as const, kind: 'secret' as const, id: 'key:k1', name: 'automation', access: {
    permissions: ['documents:read'] as const, models: ['articles'] as const, locales: ['en'] as const,
  } }

  test('uses only the key grants and never inherits an Owner grant', () => {
    expect(authorizeAccess(key, { permission: 'documents:read', model: true, locale: 'query' }, { model: 'articles', locale: 'en' })).toEqual({ allowed: true })
    expect(authorizeAccess(key, { permission: 'documents:write', model: true }, { model: 'articles' })).toMatchObject({ allowed: false })
    expect(authorizeAccess(key, { permission: 'documents:read', model: true, locale: 'query' }, { model: 'private', locale: 'en' })).toMatchObject({ allowed: false })
    expect(authorizeAccess(key, { permission: 'documents:read', model: true, locale: 'query' }, { model: 'articles', locale: 'fr' })).toMatchObject({ allowed: false })
    expect(authorizeAccess(key, { permission: 'human' }, {})).toMatchObject({ allowed: false })
  })

  test('requires an explicit draft capability for new Secret Keys while preserving legacy key behavior', () => {
    const restricted = { ...key, access: { ...key.access, fields: [] } }
    expect(authorizeAccess(restricted, { permission: 'documents:read', model: true, draft: true }, { model: 'articles' })).toMatchObject({ allowed: false })
    const preview = { ...restricted, access: { ...restricted.access, permissions: ['documents:read', 'content:draft'] as const } }
    expect(authorizeAccess(preview, { permission: 'documents:read', model: true, draft: true }, { model: 'articles' })).toEqual({ allowed: true })
    expect(authorizeAccess(key, { permission: 'documents:read', model: true, draft: true }, { model: 'articles' })).toEqual({ allowed: true })
  })
})
