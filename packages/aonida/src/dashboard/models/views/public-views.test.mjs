import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { test, expect, vi } from 'vite-plus/test'
import { ListView, DetailView } from './public-views.js'
import { ViewRegion } from '../view-regions.js'
import { Composer } from '../composer.js'

vi.mock('./collection-view.js', () => ({
  ModelTable: ({ model, initialPageSize }) => h(ViewRegion, { name: 'root' }, model + '-' + initialPageSize),
}))
vi.mock('./document-view.js', () => ({
  ModelForm: ({ model, id }) => h('div', null, h(ViewRegion, { name: 'header' }, 'Detail title'),
    h(Composer, { fields: [], renderField: () => null }, model + '-' + id)),
}))

test('default, local override and manual list composition retain the configured resource', () => {
  const props = { model: 'article', pageSize: 50 }
  expect(render(h(ListView, props))).toContain('article-50')
  expect(render(h(ListView.Root, props, ({ renderDefault }) => h('strong', null, renderDefault())))).toBe('<strong>article-50</strong>')
  expect(render(h(ListView.Root, props, 'Custom'))).toBe('Custom')
})

test('detail defaults and manual layouts share the same model editor', () => {
  const props = { model: 'article', id: '42' }
  expect(render(h(DetailView, props))).toContain('Detail title')
  expect(render(h(DetailView.Root, props, ({ renderDefault }) => h('article', null, renderDefault()))))
    .toBe('<div><article>article-42</article></div>')
})
