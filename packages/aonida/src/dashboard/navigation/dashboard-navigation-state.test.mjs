import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { test, expect, vi, afterEach } from 'vite-plus/test'
import { useDashboardNavigationState } from './dashboard-navigation-state.js'
const sections = [
  { id: 'desk', destinations: ['books', 'news'] },
  { id: 'library', destinations: ['books', 'archive'] },
]
function open(scope = 'alice', current) {
  let state
  function Shell() {
    state = useDashboardNavigationState(scope, sections, current)
    return null
  }
  renderToStaticMarkup(createElement(Shell))
  return state
}
function storage(initial) {
  const store = new Map([['alice:navigation:v1', initial]])
  vi.stubGlobal('localStorage', {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value),
  })
  return store
}
afterEach(() => vi.unstubAllGlobals())

test('shared destinations honor the chosen section and fall back when the last destination is withdrawn', () => {
  storage(
    JSON.stringify({
      section: 'library',
      occurrence: 'library-copy',
      last: { desk: 'blocked', library: 'archive' },
      expanded: { a: true, b: 1 },
      sidebarOpen: false,
    }),
  )
  const nav = open('alice', 'books')
  expect(nav).toMatchObject({
    activeId: 'library',
    occurrence: 'library-copy',
    sidebarOpen: false,
    expanded: { a: true },
  })
  expect(nav.sectionDestination(sections[0])).toBe('books')
  expect(nav.sectionDestination(sections[1])).toBe('archive')
  expect(open('alice', 'news').activeId).toBe('desk')
  expect(open('bob', 'books')).toMatchObject({ activeId: 'desk', sidebarOpen: true, expanded: {} })
})
test('independent shells merge expansion and sidebar changes and reveal only explicitly collapsed ancestors', () => {
  storage()
  const a = open(),
    b = open()
  a.setExpanded('one', false)
  b.setExpanded('two', false)
  a.setSidebarOpen(false)
  b.reveal(['one', 'missing'])
  a.select('library', 'copy')
  expect(open()).toMatchObject({
    expanded: { one: true, two: false },
    sidebarOpen: false,
    activeId: 'library',
    occurrence: 'copy',
  })
})
test('malformed, oversized and anonymous state cannot restore a previous preference', () => {
  for (const value of [
    '{',
    'null',
    '[]',
    JSON.stringify({ sidebarOpen: false, invalid: 'x'.repeat(160000) }),
  ]) {
    const store = storage(value)
    expect(open()).toMatchObject({ activeId: 'desk', expanded: {}, sidebarOpen: true })
    open('').setSidebarOpen(false)
    expect([...store.values()]).toEqual([value])
  }
})
