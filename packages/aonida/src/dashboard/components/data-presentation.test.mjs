import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { QueryClient, InfiniteQueryObserver } from '@tanstack/react-query'
import { cursorOptions, DataGrid, DataList, DataTable } from './data-presentation.js'
import { VirtualGrid, VirtualList } from './virtual-collection.js'
import { ListState } from '../models/view-state.js'

const data = { results: [{ id: 'a', title: 'Book' }] }
const child = item => item.title

test('reuses parent data without any query provider, including a matching explicit model', () => {
  const view = { model: { id: 'article', fields: [] }, result: data, selection: ['a'] }
  const html = render(h(ListState.Provider, { value: view },
    h(DataList, null, child), h(DataGrid, { model: 'article' }, child), h(DataTable, { columns: ['title'] })))
  expect(html.match(/Book/g)).toHaveLength(3)
  expect(html).toContain('role="checkbox"')
})

test('custom result, bound query and infinite pages retain caller ownership', () => {
  const query = { use: vi.fn(() => ({ data })) }
  const input = { days: 30 }
  expect(render(h(DataTable, { query, input, columns: ['title'] }))).toContain('Book')
  expect(query.use).toHaveBeenCalledExactlyOnceWith(input)
  expect(render(h(DataList, { query: { data: { pages: [data, { results: [{ id: 'b', title: 'Note' }] }] } } }, child))).toContain('Note')
  expect(() => render(h(DataGrid, { model: 'x', query: { data } }, child))).toThrow('Choose a model')
  expect(() => render(h(DataTable))).toThrow('requires a parent')
})

test('handles empty, pending and failed queries without printing private errors', () => {
  for (const [query, role] of [[{data: {results: []}}, 'status'], [{isPending:true}, 'status'], [{isError:true, error: 'secret'}, 'alert']]) {
    const html = render(h(DataList, { query }, child))
    expect(html).toContain('role="' + role + '"')
    expect(html).not.toContain('secret')
  }
})

test('virtual layouts measure only a window and expose absolute positions', () => {
  const items = Array.from({ length: 500 }, (_, i) => ({ id: String(i), title: 'Row ' + i }))
  for (const component of [VirtualList, VirtualGrid]) {
    const html = render(h(component, { items }, child))
    expect(html).toContain('aria-setsize="500"')
    expect(html).toContain('aria-posinset="1"')
    expect(html).not.toContain('Row 499')
  }
  expect(() => render(h(VirtualGrid, { items, columns: 0 }, child))).toThrow('column count')
})

test('numbered pages expose server navigation only when a page owner exists', () => {
  const query = { data: { ...data, pagination: { mode: 'page', page: 1, nav: { pages: { next: 2, prev: null } } } } }
  const html = render(h(DataList, { query, onPageChange: vi.fn() }, child))
  expect(html.match(/<button/g)).toHaveLength(2)
  expect(html.match(/ disabled=""/g)).toHaveLength(1)
  expect(render(h(DataList, { query }, child))).not.toContain('<button')
})

test('cursor requests follow opaque cursors both ways and retain at most five pages', async () => {
  const client = { listDocuments: vi.fn(async (_, {pagination}, signal) => {
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(pagination.mode).toBe('cursor')
    const index = Number(pagination.after ?? pagination.before ?? 0)
    return { results: [{id: String(index)}], pagination: { mode:'cursor', nav: { cursors: {
      next: index < 5 ? String(index + 1) : null, prev: index > 0 ? String(index - 1) : null,
    } } } }
  }) }
  const cache = new QueryClient()
  const observer = new InfiniteQueryObserver(cache, cursorOptions(client, 'article'))
  await observer.refetch()
  for (let i = 0; i < 5; i++) await observer.fetchNextPage()
  const result = observer.getCurrentResult()
  expect(result.hasNextPage).toBe(false)
  expect(result.data.pages.map(page => page.results[0].id)).toEqual(['1','2','3','4','5'])
  await observer.fetchPreviousPage()
  expect(client.listDocuments.mock.calls.at(-1)[1].pagination).toEqual({ mode:'cursor', limit:40, before:'0' })
  cache.clear()
})
