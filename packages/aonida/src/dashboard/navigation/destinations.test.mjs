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
