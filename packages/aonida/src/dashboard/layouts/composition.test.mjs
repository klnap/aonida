import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { Page, Section } from './page.js'
import { Field } from './field.js'

test('the toolbar and optional aside belong to their own layout levels', () => {
  const Article = () => h(Page.Content, null, h(Section, null,
    h(Section.Header, null, h(Section.Title, null, 'Details'), h(Section.Description, null, 'More')),
    h(Section.Content, null, 'Content')))
  const html = render(h(Page, null,
    h(Page.Header, null,
      h(Page.Heading, null, h(Page.Title, null, 'Articles'), h(Page.Description, null, 'Intro')),
      h(Page.Actions, null, 'Create'), h(Page.Toolbar, null, 'Filter')),
    h(Page.Body, null, h(Article), h(Page.Aside, null, 'Meta'))))
  expect(html).toMatch(/<header.*<h1.*Articles.*Intro.*Create.*basis-full.*Filter.*<\/header>.*<section.*<h2.*Details.*More.*Content.*<aside.*Meta/)
  expect(render(h(Page.Body, null, h(Article)))).not.toContain('<aside')
  expect(Page).not.toHaveProperty('Footer')
})

test('each field links its control to the label through intervening JSX', () => {
  const Control = () => h(Field.Control, { required: true })
  const field = name => h(Field, { name, invalid: true },
    h(Field.Label, null, name), h(Field.Description, null, 'Help'),
    h(Control), h(Field.Error, null, 'Required'), h(Field.Actions, null, 'Reset'))
  const html = render(h('form', null, field('Title'), field('Author')))
  const labels = [...html.matchAll(/<label[^>]* for="([^"]+)"/g)].map(m => m[1])
  expect(new Set(labels).size).toBe(2)
  for (const id of labels) expect(html).toContain('id="' + id + '"')
  expect(html).toContain('aria-invalid="true"')
  expect(html).toContain('role="alert"')
  expect(html).toContain('Required')
})
