import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { normalizeDashboardPlanDeclarations } from './dashboard-config.js'
import { compileDashboardPlan } from '../extensions/plan.js'
import { DashboardPlanContext, Slot } from '../extensions/injection-zone.js'
import { ExtensionScope, TargetRendererContext } from '../extensions/scope.js'
import { Page, Section } from '../layouts/page.js'
import { Field } from '../layouts/field.js'

function render(declarations, children, model = 'articles', renderTarget) {
  const plan = compileDashboardPlan([{ id: 'app', plan: normalizeDashboardPlanDeclarations(declarations) }])
  const scoped = h(ExtensionScope, { model, view: 'document' }, children)
  const target = renderTarget ? h(TargetRendererContext.Provider, { value: renderTarget }, scoped) : scoped
  return renderToStaticMarkup(h(DashboardPlanContext.Provider, { value: plan }, target))
}

test('standard and custom aside layouts resolve the scoped panel exactly once', () => {
  const seo = [{ name: 'seo', zone: 'page.aside', models: ['articles'], component: () => h('b', null, 'SEO') }]
  expect(render(seo, h(Page.Aside))).toContain('<b>SEO</b>')
  expect(render(seo, h(Page.Aside), 'orders')).not.toContain('SEO')
  const custom = h(Page.Aside, null, 'Custom', h(Slot, { name: 'page.aside' }))
  expect(render(seo, custom).match(/SEO/g)).toHaveLength(1)
  expect(render(seo, custom)).toContain('Custom<b>SEO</b>')
})

test('title, toolbar, nested section and field targets respect their own scopes', () => {
  const extensions = [
    { name: 'wrap', wrap: 'page.title', component: ({ children }) => h('mark', null, children) },
    { name: 'tools', zone: 'page.toolbar', component: () => 'Tools' },
    { name: 'custom-slug', replace: 'field.control', fields: ['slug'], component: ({ context }) => h('input', { name: context.field }) },
  ]
  const html = render(extensions, h(Page, null,
    h(Page.Header, { title: 'Article' }),
    h(Page.Body, null, h(Page.Content, null, h(Section, null, h(Section, null,
      h(Field, { name: 'slug' }, h(Field.Control, { placeholder: 'original' })),
      h(Field, { name: 'title' }, h(Field.Control, { placeholder: 'unchanged' }))))))))
  expect(html).toMatch(/<mark><h1[^>]*>Article<\/h1><\/mark>/)
  expect(html).toMatch(/Tools.*<\/header>/)
  expect(html).toContain('name="slug"')
  expect(html).toContain('placeholder="unchanged"')
  expect(html).not.toContain('placeholder="original"')
})


test('publishing controls move into the Page toolbar and keep their scoped action', () => {
  const plan = [{ name: 'publish', move: 'editor.publish', to: 'page.toolbar', models: ['articles'], views: ['document'] }]
  const header = h(Page.Header, null, h(Page.Toolbar, null,
    h(Slot, { name: 'editor.publish' }, h('button', null, 'Publish article'))))
  const html = render(plan, h(Page, null, header), 'articles', target =>
    target === 'editor.publish' ? h('button', { type: 'button' }, 'Publish article') : null)
  expect(html.match(/Publish article/g)).toHaveLength(1)
  expect(html).toMatch(/<button[^>]*>Publish article<\/button>/)
  expect(render(plan, h(Page, null, h(Page.Header, null, h(Page.Toolbar))), 'orders', target =>
    target === 'editor.publish' ? h('button', null, 'Publish article') : null)).not.toContain('Publish article')
})

test('article fixture composes a scoped panel, title wrapper, replacement control and one moved publish action', () => {
  const declarations = [
    { name: 'seo', zone: 'page.aside', models: ['article'], views: ['document'], component: () => h('aside', null, 'SEO') },
    { name: 'slug', replace: 'field.control', models: ['article'], fields: ['slug'],
      component: ({ context }) => h('input', { name: context.field, 'aria-label': 'Slug' }) },
    { name: 'title', wrap: 'page.title', models: ['article'], component: ({ children }) => h('div', { 'data-title-wrapper': '' }, children) },
    { name: 'publish', move: 'editor.publish', to: 'page.toolbar', models: ['article'], views: ['document'] },
  ]
  const page = h(Page, null,
    h(Page.Header, { title: 'Article' }),
    h(Page.Body, null, h(Page.Content, null, h(Section, null,
      h(Field, { name: 'slug' }, h(Field.Control, { placeholder: 'built-in slug' })),
      h(Field, { name: 'title' }, h(Field.Control, { placeholder: 'unchanged title input' }))))),
    h(Page.Aside),
  )
  const html = render(declarations, page, 'article', target => target === 'editor.publish' ? h('button', null, 'Publish') : null)
  expect(html.match(/SEO/g)).toHaveLength(1)
  expect(html).toContain('name="slug"')
  expect(html).not.toContain('built-in slug')
  expect(html).toContain('unchanged title input')
  expect(html).toContain('data-title-wrapper=""')
  expect(html.match(/<button/g)).toHaveLength(1)
  const secondModel = render(declarations, page, 'second-model', target => target === 'editor.publish' ? h('button', null, 'Publish') : null)
  expect(secondModel).not.toContain('SEO')
  expect(secondModel).toContain('built-in slug')
  expect(secondModel).not.toContain('data-title-wrapper')
})

test('wrapping a nested section preserves its contents without recursive contributions', () => {
  const plan = [{ name: 'box', wrap: 'section.root', component: ({ children }) =>
    h('div', null, 'Wrapper', children, h(Slot, { name: 'section.root' })) }]
  const html = render(plan, h(Section, null, h(Section, null, 'Nested fields')))
  expect(html.match(/Wrapper/g)).toHaveLength(1)
  expect(html).toContain('Nested fields')
})

test('moving publish preserves its wrapper once and skips it when the guarded action is absent', () => {
  const plan = [
    { name: 'label', wrap: 'editor.publish', component: ({ children }) => h('mark', null, children) },
    { name: 'publish', move: 'editor.publish', to: 'page.toolbar' },
  ]
  const page = h(Page.Toolbar, null, h(Slot, { name: 'editor.publish' }, 'Original'))
  const html = render(plan, page, 'articles', () => h('button', null, 'Publish'))
  expect(html).toContain('<mark><button>Publish</button></mark>')
  expect(html.match(/Publish/g)).toHaveLength(1)
  expect(html).not.toContain('Original')
  expect(render(plan, page, 'articles', () => null)).not.toContain('<mark>')
})
