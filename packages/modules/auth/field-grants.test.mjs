import { expect, test } from 'vite-plus/test'
import {
  PermissionRegistry,
  authorizeModuleAccess,
  authorizeRoleFieldWrite,
  roleHasEveryFieldGrant,
} from './permissions.js'

const sections = {
  name: 'sections',
  type: 'blocks',
  localized: false,
  blocks: [
    {
      id: 'hero',
      fields: [
        {
          name: 'rows',
          type: 'array',
          localized: false,
          fields: [{ name: 'caption', type: 'text', localized: false }],
        },
      ],
    },
    { id: 'note', fields: [{ name: 'body', type: 'text', localized: false }] },
  ],
}
const grants = [
  'field.post.sections:write',
  'field.post.hero.sections.rows:write',
  'field.post.hero.sections.rows.caption:write',
  'field.post.note.sections.body:write',
]
const hero = { id: 'a', type: 'hero', rows: [{ id: 'row', caption: 'new' }] }
const note = { id: 'b', type: 'note', body: 'text' }
const write = (value, permissions = grants) =>
  authorizeRoleFieldWrite('post', sections, value, permissions, 'sections', undefined, false)

test('replacement needs every nested write grant even for removed variants and omitted rows', () => {
  for (const value of [[], [hero], [note], [hero, note]]) {
    expect(write(value)).toBe(true)
    for (const missing of grants) {
      const partial = grants
        .filter((id) => id !== missing)
        .concat(missing.replace(':write', ':read'))
      expect(write(value, partial), missing).toBe(false)
    }
  }
  expect(roleHasEveryFieldGrant('post', [sections], grants, 'read')).toBe(false)
  expect(
    roleHasEveryFieldGrant(
      'post',
      [sections],
      grants.map((id) => id.replace(':write', ':read')),
      'read',
    ),
  ).toBe(true)
})

test('row identity metadata does not admit unknown fields, variants or malformed replacements', () => {
  expect(write(undefined)).toBe(true)
  expect(write([{ type: 'hero', rows: undefined }])).toBe(true)
  for (const value of [
    null,
    {},
    [hero, null],
    [[]],
    [{}],
    [{ type: 1 }],
    [{ type: 'other' }],
    [{ ...note, rows: [] }],
    [{ ...hero, body: 'wrong variant' }],
    ...[null, {}, [null], [[]], [{ caption: 'ok' }, { type: 'note' }]].map((rows) => [
      { ...hero, rows },
    ]),
  ]) {
    expect(write(value), JSON.stringify(value)).toBe(false)
  }
})

test('localized scope applies recursively even with all grants', () => {
  const localized = {
    ...sections,
    blocks: [{ id: 'note', fields: [{ ...sections.blocks[1].fields[0], localized: true }] }],
  }
  expect(authorizeRoleFieldWrite('post', localized, [note], grants)).toBe(true)
  expect(
    authorizeRoleFieldWrite('post', localized, [note], grants, 'sections', undefined, false),
  ).toBe(false)
})

test('schema selection keeps sibling model names separate and preserves block-qualified permissions', () => {
  const registry = new PermissionRegistry(
    [],
    ['Post', 'Posts'].map((id) => ({ id, fields: [sections] })),
  )
  const ids = registry.forModel('Post').map((item) => item.id)
  expect(ids.filter((id) => id.endsWith(':write'))).toEqual(grants)
  expect(ids.filter((id) => id.startsWith('model.'))).toEqual([
    'model.post:read',
    'model.post:create',
    'model.post:update',
    'model.post:delete',
  ])
  expect(registry.forResource('field.post.hero.sections.rows').map((item) => item.action)).toEqual([
    'read',
    'write',
  ])
})

function assets(label) {
  return new PermissionRegistry([
    {
      name: 'assets',
      permissions: [
        { id: 'assets:process', resource: 'assets', action: 'process', label, group: 'assets' },
      ],
    },
  ])
}

test('module ownership and actor grants are independent gates even for administrators', () => {
  const registry = assets('Process')
  expect(
    authorizeModuleAccess(
      { type: 'user', superAdmin: true },
      registry,
      'other',
      { permission: 'assets:process' },
      {},
    ),
  ).toMatchObject({
    allowed: false,
    reason: expect.stringMatching(/not registered by this module/i),
  })
  const access = (module, permission, permissions = [], superAdmin = false) =>
    authorizeModuleAccess(
      { type: 'user', permissions, superAdmin },
      registry,
      module,
      { permission },
      {},
    ).allowed
  expect(access('assets', 'assets:process', ['assets:process'])).toBe(true)
  expect(access('assets', 'assets:process')).toBe(false)
  expect(access('other', 'assets:process', ['assets:process'], true)).toBe(false)
  expect(access('assets', 'documents:read', [], true)).toBe(false)
  expect(access('assets', 'assets:unknown', [], true)).toBe(false)
  expect(access('assets', 'human', [], true)).toBe(true)
  expect(access('assets', 'human')).toBe(false)
})

test('localized labels cannot be rewritten through the original contribution or a registry lookup', () => {
  const label = { en: 'Process' }
  const registry = assets(label)
  label.en = 'Changed'
  const read = () => registry.get('assets:process').label
  expect(read()).toEqual({ en: 'Process' })
  for (const copy of [
    read(),
    registry.all().find((item) => item.id === 'assets:process').label,
    registry.forResource('assets')[0].label,
  ]) {
    copy.en = 'Changed'
    expect(read()).toEqual({ en: 'Process' })
  }
})

test('block writes use the named child scope and deny an unavailable variant list', () => {
  const block = {
    id: 'note',
    fields: [{ name: 'heading', type: 'text', localized: true }, ...sections.blocks[1].fields],
  }
  const permissions = [...grants, 'field.post.note.sections.heading:write']
  const allowed = (blocks) =>
    authorizeRoleFieldWrite(
      'post',
      { ...sections, blocks },
      [note],
      permissions,
      'sections',
      undefined,
      false,
    )
  expect(allowed([block])).toBe(true)
  expect(allowed(undefined)).toBe(false)
})
