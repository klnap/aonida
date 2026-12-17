import { expect, test } from 'vite-plus/test'
import { changePresetLibrary as apply } from './query-preset-changes.js'

const empty = { groups: [], presets: [] }
const create = {
  action: 'createPreset',
  name: '  Articles  ',
  source: 'query articles',
  variables: '{"locale":"pl"}',
  groupId: null,
}
const target = ({ id, version }) => ({ id, version })
const rejected = (library, command, status, code) => {
  const original = structuredClone(library)
  expect(() => apply(library, command)).toThrow(expect.objectContaining({ status, code }))
  expect(library).toEqual(original)
}

test('deleting a group detaches only its own presets and prevents stale saves from restoring membership', () => {
  const grouped = apply(empty, { action: 'createGroup', name: ' News ' })
  const [group] = grouped.groups
  expect(group.name).toBe('News')
  const withMember = apply(grouped, { ...create, groupId: group.id })
  const library = apply(withMember, { ...create, name: 'Independent' })
  const [member, other] = library.presets
  const renamed = apply(library, { action: 'renameGroup', ...target(group), name: 'New name' })
  rejected(renamed, { action: 'deleteGroup', ...target(group) }, 409, 'PRESET_CONFLICT')
  const after = apply(renamed, { action: 'deleteGroup', ...target(renamed.groups[0]) })
  expect(after.groups).toEqual([])
  expect(after.presets[0]).toMatchObject({
    name: 'Articles',
    id: member.id,
    groupId: null,
    version: 2,
    source: create.source,
  })
  expect(after.presets[1]).toEqual(other)
  expect(member.groupId).toBe(group.id)
  rejected(
    after,
    { action: 'updatePreset', ...target(member), source: 'stale', variables: '{}' },
    409,
    'PRESET_CONFLICT',
  )
  rejected(
    after,
    { action: 'movePreset', ...target(after.presets[0]), groupId: group.id },
    400,
    'INVALID_PRESET',
  )
})

test('duplication uses the reviewed source and variables while isolating favorites and edits', () => {
  const grouped = apply(empty, { action: 'createGroup', name: 'Desk' })
  const library = apply(grouped, { ...create, groupId: grouped.groups[0].id })
  const favorite = apply(library, {
    action: 'favoritePreset',
    ...target(library.presets[0]),
    isFavorite: true,
  })
  const original = favorite.presets[0]
  const duplicate = {
    action: 'duplicatePreset',
    name: 'Copy',
    source: 'ignored',
    variables: '{}',
    groupId: null,
  }
  rejected(favorite, { ...duplicate, ...target(library.presets[0]) }, 409, 'PRESET_CONFLICT')
  const copies = apply(favorite, { ...duplicate, ...target(original) })
  const copy = copies.presets[1]
  expect(copy.id).not.toBe(original.id)
  expect(copy).toMatchObject({
    source: create.source,
    variables: create.variables,
    groupId: original.groupId,
    isFavorite: false,
    version: 1,
  })
  const updated = apply(copies, {
    action: 'updatePreset',
    ...target(copy),
    source: 'edited',
    variables: '{}',
  })
  const moved = apply(updated, {
    action: 'movePreset',
    ...target(updated.presets[1]),
    groupId: null,
  })
  const renamed = apply(moved, {
    action: 'renamePreset',
    ...target(moved.presets[1]),
    name: ' Personal ',
  })
  expect(renamed.presets[1]).toMatchObject({
    groupId: null,
    source: 'edited',
    name: 'Personal',
    version: 4,
  })
  expect(renamed.presets[0]).toEqual(original)
  const remove = { action: 'deletePreset', ...target(renamed.presets[1]) }
  const deleted = apply(renamed, remove)
  expect(deleted).toEqual(favorite)
  rejected(deleted, remove, 404, 'PRESET_MISSING')
})

test('UTF-8 byte budgets and malformed values reject the whole edit', () => {
  const source = 'ą'.repeat(32768),
    variables = '🦊'.repeat(4096)
  const library = apply(empty, { ...create, source, variables })
  const key = target(library.presets[0])
  expect(library.presets[0]).toMatchObject({ source, variables })
  for (const command of [
    { action: 'updatePreset', ...key, source: source + 'a', variables: '' },
    { action: 'updatePreset', ...key, source: 'partial', variables: variables + 'a' },
    { action: 'favoritePreset', ...key, isFavorite: 'false' },
    { action: 'renamePreset', ...key, name: '  ' },
    { ...create, name: 'NUL\0name' },
    null,
    [],
  ])
    rejected(library, command, 400, 'INVALID_PRESET')
})

test('capacity limits still permit deletion and reclaim space for another preset', () => {
  let full = empty
  for (let i = 0; i < 100; i++) full = apply(full, { ...create, name: 'Query ' + i })
  rejected(full, create, 422, 'PRESET_LIMIT')
  const freed = apply(full, { action: 'deletePreset', ...target(full.presets[0]) })
  expect(apply(freed, create).presets.at(-1).name).toBe('Articles')
  let large = empty
  for (let i = 0; i < 22; i++) large = apply(large, { ...create, source: 'x'.repeat(65536) })
  rejected(
    large,
    { action: 'duplicatePreset', ...target(large.presets[0]), name: 'Overflow' },
    422,
    'PRESET_LIMIT',
  )
})
