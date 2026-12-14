import { describe, expect, test } from 'vite-plus/test'
import type { CompiledField } from 'aonida/internal'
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

test('a Secret Key cannot read a computed or generated value without its nested sources', () => {
  const fields = [
    field('profile', 'profile', 'group', { fields: [field('privateNote', 'profile.privateNote', 'text')] }),
    field('derived', 'derived', 'computed', { expression: { op: 'field', path: 'profile.privateNote' } }),
    field('stored', 'stored', 'generated', { expression: { op: 'field', path: 'derived' } }),
  ]
  const grants = ['profile', 'derived', 'stored'].map(path => ({ path, read: true, write: false }))
  expect(secretFieldPermissions('articles', fields, grants)).toEqual(['field.articles.profile:read'])
  expect(secretFieldPermissions('articles', fields, [...grants, { path: 'profile.privateNote', read: true, write: false }]))
    .toContain('field.articles.stored:read')
})

test('a Secret Key can read a cross-model computed value only with target model and field scope', () => {
  const categories = { id: 'categories', fields: [field('label', 'label', 'text')] }
  const articleFields = [
    field('category', 'category', 'relationship', { relationTo: 'categories' }),
    field('categoryLabel', 'categoryLabel', 'computed', { expression: { op: 'lookup', relation: 'category', field: 'label' } }),
  ]
  const sourceGrants = [
    { path: 'category', read: true, write: false },
    { path: 'categoryLabel', read: true, write: false },
  ]
  const models = [{ id: 'articles', fields: articleFields }, categories] as never
  const allGrants = [
    { model: 'articles', fields: sourceGrants },
    { model: 'categories', fields: [{ path: 'label', read: true, write: false }] },
  ]

  expect(secretFieldPermissions('articles', articleFields, sourceGrants, models, allGrants, ['articles']))
    .not.toContain('field.articles.categoryLabel:read')
  expect(secretFieldPermissions('articles', articleFields, sourceGrants, models, allGrants, ['articles', 'categories']))
    .toContain('field.articles.categorylabel:read')
})
