import { expect, test } from 'vite-plus/test'
import {
  compileDashboardNavigation as compile,
  filterDashboardNavigationModels as filter,
} from './dashboard-navigation.js'
import {
  resolveWorkspaceNavigation,
  navigationDestinations,
} from './dashboard-workspace-navigation.js'

const component = () => null
const models = [
  {
    id: 'posts',
    label: 'Posts',
    publishing: true,
    access: { read: true, published: true, trash: true },
  },
  { id: 'drafts', publishing: true, access: { read: true, published: false } },
  { id: 'assets', upload: {}, publishing: false },
]
const pages = [
  {
    id: 'reports',
    label: 'Reports',
    path: '/reports',
    component,
    available: (ctx) => ctx.stage === 'draft',
  },
  {
    id: 'mail',
    label: 'Mail',
    path: '/settings/mail',
    settings: { group: 'integrations' },
    component,
  },
]
const extensions = [
  {
    id: 'tools',
    routes: [{ id: 'export', label: 'Export', available: (ctx) => ctx.stage === 'draft' }],
  },
]
const links = [
  { model: 'posts' },
  { model: 'drafts' },
  { page: 'reports' },
  { extension: 'tools', route: 'export' },
  { page: 'mail' },
  { system: 'trash' },
  { system: 'playground' },
].map((destination) => ({ destination }))
const section = {
  id: 'content',
  label: 'Content',
  icon: component,
  landing: { model: 'posts' },
  items: links,
}
function workspace(navigation, stage, playground = false) {
  const registry = compile({ navigation, models, pages, extensions })
  return resolveWorkspaceNavigation(
    registry,
    { models },
    extensions,
    { stage },
    playground,
    {},
    (key) => key,
  )
}
const ids = (items) => items.map((item) => item.id)

test('actor filtering removes unavailable landings and empty groups without mutating shared configuration', () => {
  const hidden = { model: 'private' }
  const tree = {
    sections: [
      {
        ...section,
        landing: hidden,
        items: [
          { label: 'Parent', destination: hidden, children: [links[0], { destination: hidden }] },
        ],
      },
      { ...section, id: 'private', landing: hidden, items: [] },
    ],
  }
  const projected = filter(tree, models)
  expect(projected.sections).toHaveLength(1)
  expect(projected.sections[0]).not.toHaveProperty('landing')
  expect(projected.sections[0].items).toEqual([{ label: 'Parent', children: [links[0]] }])
  expect(workspace(projected, 'draft').sections[0].destinations).toEqual(['model:posts'])
  expect(filter(tree, [])).toBeUndefined()
  expect(tree.sections[0].items[0].destination).toEqual(hidden)
})

test('published navigation and search remove draft-only models, extensions and editorial actions', () => {
  const nav = { sections: [section] }
  const draft = workspace(nav, 'draft', true)
  expect(draft.sections[0].destinations).toEqual([
    'model:posts',
    'model:drafts',
    'page:reports',
    'extension:tools/export',
    'system:trash',
    'system:playground',
  ])
  expect(ids(draft.settingsGroups[0].items)).toEqual(['page:mail'])
  const published = workspace(nav, 'published')
  expect(published.sections[0].destinations).toEqual(['model:posts'])
  for (const unavailable of [
    'model:drafts',
    'page:reports',
    'extension:tools/export',
    'system:trash',
    'system:health',
    'system:playground',
  ]) {
    expect(published.entries.has(unavailable)).toBe(false)
    expect(ids(published.searchDestinations)).not.toContain(unavailable)
  }
})

test('upload collections are searchable as independent destinations only when explicitly selected', () => {
  const automatic = workspace(undefined, 'draft')
  expect(ids(automatic.utilities)).toContain('system:media')
  expect(ids(automatic.searchDestinations)).not.toContain('model:assets')
  const placed = workspace(
    {
      items: [
        { destination: { model: 'assets' } },
        { destination: { system: 'media' }, children: [links[0]] },
      ],
    },
    'draft',
  )
  expect(ids(navigationDestinations(placed.items))).toEqual(['model:assets', 'model:posts'])
  expect(ids(placed.searchDestinations)).toContain('model:assets')
})

test('navigation rejects ambiguous routes, unregistered destinations and cyclic or unbounded configurations', () => {
  const invalid = /Invalid Dashboard navigation/
  for (const path of ['/posts', '/POSTS', '/settings', '/two/parts', '/..', 'relative', '/inbox'])
    expect(() => compile({ models, pages: [{ ...pages[0], path }] })).toThrow(invalid)
  for (const id of ['Posts', 'settings', 'nested/id'])
    expect(() => compile({ models: [...models, { id }] })).toThrow(invalid)
  for (const destination of [
    { model: 'missing' },
    { page: 'missing' },
    { extension: 'tools', route: 'missing' },
    { system: 'unknown' },
    { model: 'posts', page: 'reports' },
  ])
    expect(() => workspace({ items: [{ destination }] }, 'draft')).toThrow(invalid)
  const cyclic = { label: 'cycle', children: [] }
  cyclic.children.push(cyclic)
  let deep = links[0]
  for (let i = 0; i < 6; i++) deep = { label: 'group', children: [deep] }
  for (const items of [
    [cyclic],
    [deep],
    Array(257).fill(links[0]),
    [
      { id: 'same', ...links[0] },
      { id: 'same', ...links[1] },
    ],
  ])
    expect(() => workspace({ items }, 'draft')).toThrow(invalid)
})

test('revoking an unlabelled parent retains accessible children in order without inventing a group', () => {
  const tree = {
    sections: [
      {
        ...section,
        landing: { model: 'drafts' },
        items: [
          links[5],
          { id: 'archive', ...links[1], children: [{ id: 'editor', ...links[0] }, links[2]] },
          links[3],
        ],
      },
    ],
  }
  expect(compile({ models, pages, extensions, navigation: tree }).sections[0].landing).toBe(
    'model:drafts',
  )
  const remaining = [models[0]]
  const restricted = compile({
    models: remaining,
    pages,
    extensions,
    navigation: filter(tree, remaining),
  })
  expect(restricted.sections[0].landing).toBeUndefined()
  expect(restricted.sections[0].items.map((item) => item.destinationKey)).toEqual([
    'system:trash',
    'model:posts',
    'page:reports',
    'extension:tools/export',
  ])
  expect(restricted.sections[0].items[1].id).toBe('id:editor')
  expect(filter(tree, models)).toEqual(tree)
})

test('model projection rejects cyclic or over-deep input before recursion and accepts shared subtrees', () => {
  const cyclic = { ...links[1], children: [] }
  cyclic.children.push(cyclic)
  expect(() => filter({ items: [cyclic] }, models)).toThrow(/Invalid Dashboard navigation/)
  let nested = links[0]
  for (let i = 0; i < 5; i++) nested = { ...links[1], children: [nested] }
  expect(
    compile({
      models: [models[0]],
      navigation: filter({ items: [nested, nested] }, [models[0]]),
    }).items.map((item) => item.destinationKey),
  ).toEqual(['model:posts', 'model:posts'])
  expect(() => filter({ items: [{ ...links[1], children: [nested] }] }, [models[0]])).toThrow(
    /at navigation: .*maximum depth/,
  )
})

test('filtered occurrences share a bounded budget across sections including unavailable links', () => {
  const make = (count) => ({
    sections: [
      { ...section, items: Array(128).fill(links[1]) },
      { ...section, id: 'other', items: Array(count).fill(links[0]) },
    ],
  })
  const allowed = [models[0]]
  expect(filter(make(128), allowed).sections[1].items).toHaveLength(128)
  expect(() => filter(make(129), allowed)).toThrow(/at navigation: .*maximum of 256/)
})

test('translated group labels survive revoked destinations and keep explicit occurrence identities', () => {
  const parent = {
    ...links[1],
    labelKey: 'navigation.dashboard',
    id: 'group',
    children: [links[0]],
  }
  const navigation = filter({ items: [parent] }, [models[0]])
  const [group] = compile({ models: [models[0]], navigation }).items
  expect(group).toMatchObject({
    id: 'id:group',
    labelKey: 'navigation.dashboard',
    children: [{ destinationKey: 'model:posts' }],
  })
  expect(group).not.toHaveProperty('destinationKey')
  expect(filter({ items: [parent] }, [])).toEqual({ items: [] })
})
