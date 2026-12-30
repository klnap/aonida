import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, afterEach, expect, test, vi } from 'vite-plus/test'
import {
  useWorkspacePreferences,
  useTranslationGridPreference,
  visibleLanguages,
  workspacePreferenceScope,
} from './workspace-preferences.js'
import { collectionFieldRenames } from './collection-field-renames.js'

// Each read starts a new session. Only persisted changes can reach the next render.
function reopen(scope, model = 'articles') {
  let session
  function Workspace() {
    const preferences = useWorkspacePreferences(scope)
    const [grid, save] = useTranslationGridPreference(scope, model)
    session = { preferences, grid, save }
    return null
  }
  renderToStaticMarkup(createElement(Workspace))
  return session
}
const alice = workspacePreferenceScope('/first', 'alice')
const other = [
  workspacePreferenceScope('/second', 'alice'),
  workspacePreferenceScope('/first', 'bob'),
  workspacePreferenceScope('/first', undefined),
]
const store = new Map()
beforeEach(() => {
  store.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  })
})
afterEach(() => vi.unstubAllGlobals())

test('recents follow the most recently viewed locale per document, evict old entries and isolate accounts', () => {
  const view = (i) => ({ model: 'articles', id: String(i), locale: 'pl' })
  for (let i = 0; i < 21; i++) reopen(alice).preferences.recordView(view(i))
  const last = { ...view(2), locale: 'en' }
  reopen(alice).preferences.recordView(last)
  reopen(alice).preferences.toggleFavorite(view(2))
  const { recents, favorites } = reopen(alice).preferences
  expect(recents).toHaveLength(20)
  expect(recents.slice(0, 2)).toEqual([last, view(20)])
  expect(recents).not.toContainEqual(view(2))
  expect(recents).not.toContainEqual(view(0))
  expect(favorites).toEqual([view(2)])
  for (const scope of other)
    expect(reopen(scope).preferences).toMatchObject({ recents: [], favorites: [] })
  reopen(alice).preferences.toggleFavorite(last)
  expect(reopen(alice).preferences.favorites).toEqual([])
  expect(reopen(alice).preferences.recents).toEqual(recents)
})

test('renamed columns keep order and visibility, current keys win and inaccessible fields disappear', () => {
  const renames = collectionFieldRenames([
    { name: 'headline', previousName: 'title' },
    { name: 'text', previousName: 'body' },
  ])
  reopen(alice).preferences.setEditorialTab('edited')
  reopen(alice).preferences.setOutlineOpen(false)
  reopen(alice).preferences.setCollectionColumnPreference('articles', {
    order: ['body', 'private', 'title', 'headline', 'body'],
    visibility: { title: true, headline: false, body: false, private: true },
  })
  const { preferences } = reopen(alice)
  expect(preferences).toMatchObject({ editorialTab: 'edited', outlineOpen: false })
  const read = (model) =>
    preferences.collectionColumnPreference(
      model,
      ['author', 'headline', 'text'],
      { author: true, headline: true },
      renames,
    )
  expect(read('articles')).toEqual({
    order: ['text', 'headline', 'author'],
    visibility: { author: true, headline: false, text: false },
  })
  expect(read('categories')).toEqual({
    order: ['author', 'headline', 'text'],
    visibility: { author: true, headline: true },
  })
})

test('translation grid restores only valid dimensions and does not cross model or user boundaries', () => {
  const empty = { order: [], widths: {}, heights: {} }
  reopen(alice).save({
    order: ['en', 'pl', 'en', 'bad locale', null],
    widths: { en: 55, pl: 0, 'bad locale': 10 },
    heights: { title: 40, body: -1, slug: 0.3 },
  })
  expect(reopen(alice).grid).toEqual({
    order: ['en', 'pl'],
    widths: { en: 55 },
    heights: { title: 40 },
  })
  expect(reopen(alice, 'categories').grid).toEqual(empty)
  for (const scope of other) expect(reopen(scope).grid).toEqual(empty)
})

test('corrupt and unavailable storage cannot break editing or introduce invalid workspace references', () => {
  store.set(alice, '{')
  expect(reopen(alice).preferences.recents).toEqual([])
  store.set(
    alice,
    JSON.stringify({
      favorites: [
        null,
        { model: 'articles', id: 1 },
        { model: 'articles', locale: 'x'.repeat(129) },
        { model: 'categories', private: 'discard' },
      ],
      editorialTab: 'unknown',
      outlineOpen: 'false',
    }),
  )
  expect(reopen(alice).preferences).toMatchObject({
    favorites: [{ model: 'categories' }],
    editorialTab: undefined,
    outlineOpen: undefined,
  })
  const denied = () => {
    throw new Error('Storage disabled')
  }
  vi.stubGlobal('localStorage', { getItem: denied, setItem: denied })
  const { preferences, grid, save } = reopen(alice)
  expect(preferences.favorites).toEqual([])
  expect(grid.order).toEqual([])
  expect(() => preferences.toggleFavorite({ model: 'articles' })).not.toThrow()
  expect(() => save(grid)).not.toThrow()
})

test('independent form and navigation writers preserve recent documents, outline state and favorites', () => {
  const shell = reopen(alice).preferences
  const form = reopen(alice).preferences
  const article = { model: 'articles', id: 'one', locale: 'pl' }
  const second = { model: 'articles', id: 'two', locale: 'en' }
  shell.recordView(article)
  form.setOutlineOpen(true)
  expect(reopen(alice).preferences.recents).toEqual([article])
  shell.toggleFavorite(article)
  form.setEditorialTab('viewed')
  shell.recordView(second)
  expect(reopen(alice).preferences).toMatchObject({
    recents: [second, article],
    favorites: [article],
    outlineOpen: true,
    editorialTab: 'viewed',
  })
  expect(reopen(other[1]).preferences.recents).toEqual([])
})

test('changing one collection does not restore stale columns for another model', () => {
  const articles = reopen(alice).preferences
  const books = reopen(alice).preferences
  const title = { order: ['native:tags', 'title'], visibility: { title: true, 'native:tags': true } }
  const author = { order: ['author'], visibility: { author: false } }
  articles.setCollectionColumnPreference('articles', title)
  books.setCollectionColumnPreference('books', author)
  expect(reopen(alice).preferences.collectionColumns).toEqual({ articles: title, books: author })
})

test('language choices stay scoped and follow permitted columns in catalog order', () => {
  const { grid, save } = reopen(alice)
  save({ ...grid, visible: ['pl', 'en', 'en', 17, '#invalid', 'obsolete'] })
  const { visible } = reopen(alice).grid
  expect(visible).toEqual(['pl', 'en', 'obsolete'])
  for (const scope of other) expect(reopen(scope).grid.visible).toBeUndefined()
  expect(reopen(alice, 'products').grid.visible).toBeUndefined()
  expect(visibleLanguages(['en', 'fr', 'pl'], visible)).toEqual(['en', 'pl'])
  expect(visibleLanguages(['pl', 'fr'], visible)).toEqual(['pl'])
  expect(visibleLanguages(['fr'], visible)).toEqual(['fr'])
  expect(visibleLanguages([], visible)).toEqual([])
  expect(visibleLanguages(['en', 'de'], [])).toEqual(['en', 'de'])
  save(grid)
  expect(visibleLanguages(['en', 'fr', 'de'], reopen(alice).grid.visible)).toEqual(['en', 'fr', 'de'])
})
