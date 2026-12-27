import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { Page } from '../layouts/page.js'
import { Toolbar } from '../components/toolbar.js'
import { Pagination } from '../components/view-pagination.js'
import { ListState, DetailState } from './view-state.js'
import { Regions, ViewRegion } from './view-regions.js'
import { collectionOptions } from '../api/dashboard-queries.js'

test('composed headers use the active resource and allow explicit titles', () => {
  const page = h(Page, null, h(Page.Header, null, h(Page.Title),
    h(Page.Description, null, 'Description'),
    h(Page.Controls, null, h(Toolbar.Start, null, 'Start'), h(Toolbar.End, null, 'End'))),
    h(Page.Toolbar, null, 'Status'), h(Page.Main, null, 'Body'), h(Page.Aside, null, 'Metadata'))
  const list = render(h(ListState.Provider, { value: { model: { labels: { plural: 'Articles' } } } }, page))
  expect(list).toMatch(/Articles.*Description.*Start.*End.*Status.*Body.*Metadata/)
  expect(render(h(DetailState.Provider, { value: { title: 'Book' } }, page))).toContain('Book')
  expect(render(h(Page.Title, null, 'Override'))).toContain('Override')
})

test('region overrides wrap or replace the already composed default', () => {
  const defaultNode = h(ViewRegion, { name: 'toolbar' }, 'Extension')
  const wrap = toolbar => render(h(Regions.Provider, { value: { toolbar } }, defaultNode))
  expect(wrap(({ renderDefault }) => h('b', null, renderDefault()))).toBe('<b>Extension</b>')
  expect(wrap(() => 'Replacement')).toBe('Replacement')
})

test('numbered pagination bounds navigation and honors server cursors', () => {
  const pagination = { mode: 'page', page: 1, limit: 20, total: { pages: 500, items: 10000 }, nav: { pages: { next: 2, prev: null } } }
  const value = { result: { results: [{ id: 'a' }], pagination }, setPageSize: vi.fn() }
  const html = render(h(ListState.Provider, { value }, h(Pagination)))
  expect(html).toContain('aria-current="page"')
  expect(html).toContain('10000')
  expect(html).toContain('disabled')
  expect(html.match(/<button/g)).toHaveLength(7)
  expect(html).toContain('value="50"')
})

test('page size enters both the server request and cache identity', async () => {
  const client = { listDocuments: vi.fn() }
  const options = size => collectionOptions(client, 'article', {}, undefined, false, undefined, size)
  expect(options(20).queryKey).toEqual(options().queryKey)
  expect(options(50).queryKey).not.toEqual(options(20).queryKey)
  await options(50).queryFn({})
  expect(client.listDocuments.mock.calls[0][1].pagination).toEqual({ mode: 'page', page: 1, limit: 50, total: true })
})

test('manual pagination can replace inherited table navigation without duplicate controls', async () => {
  const { DataTable } = await import('../components/data-presentation.js')
  const value = { model: { id: 'article', fields: [] }, selection: [], result: { results: [{ id: 'a' }],
    pagination: { mode: 'page', page: 1, limit: 20, total: { pages: 3, items: 51 }, nav: { pages: { next: 2, prev: null } } } } }
  const html = render(h(ListState.Provider, { value }, h(DataTable, { pagination: false }), h(Pagination.Next, null, 'More')))
  expect(html).toContain('More')
  expect(html).not.toContain('common.actions.next')
})
