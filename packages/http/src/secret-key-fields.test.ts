import { describe, expect, test } from 'bun:test'
import type { CompiledField } from '@aonida/backend'
import { authorizeRoleFieldWrite, isRoleQueryablePath, projectRoleDocument, secretFieldPermissions } from './admin-api.js'

const field = (name: string, path: string, type: string, extra: Partial<CompiledField> = {}): CompiledField => ({
  name, path, type, dataType: 'json', localized: true, required: false, unique: false, trackChanges: true, ...extra,
})

describe('Secret Key field grants', () => {
  const fields = [
    field('profile', 'profile', 'group', { fields: [
      field('displayName', 'profile.displayName', 'text'),
      field('privateNote', 'profile.privateNote', 'text'),
    ] }),
    field('items', 'items', 'array', { fields: [field('label', 'items[].label', 'text')] }),
    field('body', 'body', 'blocks', { blocks: [{ id: 'hero', fields: [field('title', 'body{hero}.title', 'text')] }] }),
  ]
  const grants = secretFieldPermissions('articles', fields, [
    { path: 'profile', read: true, write: true },
    { path: 'profile.displayName', read: true, write: true },
    { path: 'items', read: true, write: true },
    { path: 'items[].label', read: true, write: true },
    { path: 'body', read: true, write: true },
    { path: 'body{hero}.title', read: true, write: false },
  ])

  test('projects only granted nested fields and retains stable array and block identities', () => {
    const document = {
      id: 'doc-1', createdAt: '2026-01-01', updatedAt: '2026-01-02',
      profile: { displayName: 'Ada', privateNote: 'confidential' },
      items: [{ id: 'row-1', label: 'Visible', secret: 'confidential' }],
      body: [{ id: 'block-1', type: 'hero', title: 'Welcome', secret: 'confidential' }],
    }
    expect(projectRoleDocument('articles', document, fields, grants) as unknown).toEqual({
      id: 'doc-1', createdAt: '2026-01-01', updatedAt: '2026-01-02',
      profile: { displayName: 'Ada' }, items: [{ id: 'row-1', label: 'Visible' }],
      body: [{ id: 'block-1', type: 'hero', title: 'Welcome' }],
    })
  })

  test('uses the same field grants for nested writes, filtering and sorting', () => {
    expect(authorizeRoleFieldWrite('articles', fields[0]!, { displayName: 'Grace' }, grants)).toBe(true)
    expect(authorizeRoleFieldWrite('articles', fields[0]!, { privateNote: 'changed' }, grants)).toBe(false)
    expect(authorizeRoleFieldWrite('articles', fields[2]!, [{ id: 'block-1', type: 'hero', title: 'Changed' }], grants)).toBe(false)
    expect(isRoleQueryablePath('articles', fields, 'profile.displayName', grants)).toBe(true)
    expect(isRoleQueryablePath('articles', fields, 'profile.privateNote', grants)).toBe(false)
  })
})
