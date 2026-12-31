import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { DashboardExtensionsContext } from './dashboard-actions.js'
import { DashboardPlanContext, ExtensionPoint } from './injection-zone.js'
import { compileDashboardPlan, selectDashboardPlan } from './plan.js'
import { dashboardPlanTargetInventory, dashboardPlanTargets, targetKind } from './plan-targets.js'

const component = () => h('b', null, 'extension')
const entry = (id, operation = 'zone', extra = {}) => ({
  id,
  operation,
  target: 'page.aside',
  ...(operation === 'move' ? { to: 'page.toolbar' } : {}),
  ...(operation === 'remove' || (operation === 'move' && !extra.component) ? {} : { component }),
  ...extra,
})

const renderPoint = (extensions, name, children, context = {}, extra = {}) => {
  const plan = compileDashboardPlan(extensions)
  return renderToStaticMarkup(h(DashboardExtensionsContext.Provider, { value: extensions },
    h(DashboardPlanContext.Provider, { value: plan },
      h(ExtensionPoint, { name, context, ...extra }, children))))
}

test('compiles extension-owned metadata and deterministic positions independent of input order', () => {
  const first = {
    id: 'alpha',
    plan: [entry('seo', 'zone', { order: 2 }), entry('wrap', 'wrap', { after: 'alpha.seo' })],
  }
  const second = { id: 'beta', plan: [entry('panel', 'zone', { order: 1 })] }
  const a = compileDashboardPlan([first, second])
  const b = compileDashboardPlan([second, first])
  expect(a.entries.map((item) => item.identity)).toEqual(b.entries.map((item) => item.identity))
  expect(a.owners).toEqual(['alpha', 'beta'])
  expect(selectDashboardPlan(a, 'page.aside', { model: 'article' })).toHaveLength(3)
  expect(a.byTarget.get('page.aside')).toHaveLength(3)
})

test('orders each target independently and requires local anchors or a move', () => {
  const aside = entry('aside', 'zone', { order: 20 })
  const asideFirst = entry('asideFirst', 'zone', { order: 10 })
  const toolbar = entry('toolbar', 'zone', { target: 'page.toolbar', order: 100 })
  const a = compileDashboardPlan([{ id: 'app', plan: [aside, toolbar, asideFirst] }])
  const b = compileDashboardPlan([{ id: 'app', plan: [
    aside, { ...toolbar, order: -100 }, asideFirst,
  ] }])
  expect(a.byTarget.get('page.aside').map(item => item.identity))
    .toEqual(b.byTarget.get('page.aside').map(item => item.identity))
  expect(() => compileDashboardPlan([{ id: 'app', plan: [
    entry('aside', 'zone', { after: 'app.toolbar' }),
    entry('toolbar', 'zone', { target: 'page.toolbar' }),
  ] }])).toThrow(/anchor app\.toolbar.*page\.toolbar.*page\.aside/)
  expect(() => compileDashboardPlan([{ id: 'app', plan: [
    entry('aside', 'zone', { after: '?app.toolbar' }),
    entry('toolbar', 'zone', { target: 'page.toolbar' }),
  ] }])).not.toThrow()
  expect(() => compileDashboardPlan([{ id: 'app', plan: [
    entry('move', 'move', { target: 'editor.publish', to: 'page.toolbar', after: 'app.toolbar' }),
    entry('toolbar', 'zone', { target: 'page.toolbar' }),
  ] }])).not.toThrow()
})

test('exports a complete stable inventory with the actual element and zone kinds', () => {
  expect(dashboardPlanTargetInventory.map(target => target.id)).toEqual(dashboardPlanTargets)
  expect(new Set(dashboardPlanTargetInventory.map(target => target.id)).size).toBe(dashboardPlanTargets.length)
  expect(dashboardPlanTargetInventory.every(target => target.owner === 'aonida' && target.operations.includes('wrap') && target.context.length > 0)).toBe(true)
  expect(dashboardPlanTargetInventory.filter(target => target.kind === 'zone').every(target => target.operations.includes('zone'))).toBe(true)
  expect(dashboardPlanTargetInventory.filter(target => target.kind === 'element').every(target => !target.operations.includes('zone'))).toBe(true)
  expect(dashboardPlanTargetInventory.find(target => target.id === 'editor.publish')).toMatchObject({ kind: 'element', movableRenderer: true })
  for (const target of dashboardPlanTargets) expect(targetKind(target)).toBe(dashboardPlanTargetInventory.find(item => item.id === target)?.kind)
})

test('rejects duplicate IDs, scoped singleton conflicts, missing targets and cycles', () => {
  expect(() => compileDashboardPlan([{ id: 'alpha', plan: [entry('same'), entry('same')] }])).toThrow(/Duplicate/)
  expect(() => compileDashboardPlan([{ id: 'alpha', plan: [entry('one', 'replace'), entry('two', 'replace')] }])).toThrow(/Conflicting/)
  expect(() => compileDashboardPlan([{ id: 'alpha', plan: [entry('one', 'zone', { before: 'missing' })] }])).toThrow(/Missing/)
  expect(() => compileDashboardPlan([{ id: 'alpha', plan: [
    entry('one', 'zone', { before: 'alpha.two' }), entry('two', 'zone', { before: 'alpha.one' }),
  ] }])).toThrow(/cycle/i)
  expect(() => compileDashboardPlan([{ id: 'alpha', plan: [
    entry('article', 'replace', { models: ['articles'] }), entry('page', 'replace', { models: ['pages'] }),
  ] }])).not.toThrow()
})

test('conflict diagnostics identify both extension owners for a canonical Inspector target', () => {
  const replacement = (id) => entry(id, 'replace', { target: 'page.title' })
  expect(() => compileDashboardPlan([
    { id: 'editorial', plan: [replacement('title')] },
    { id: 'branding', plan: [replacement('title')] },
  ])).toThrow(/Conflicting Dashboard replace at page\.title: editorial\.title, branding\.title/)
})

test('renders zones, wraps and replacements through an actual React render', () => {
  const Mark = () => h('strong', null, 'SEO')
  const Wrap = ({ children }) => h('section', null, children)
  const extensions = [{ id: 'seo', plan: [
    entry('panel', 'zone', { component: Mark }),
    entry('title', 'wrap', { target: 'page.title', component: Wrap }),
    entry('replacement', 'replace', { target: 'field.control', component: Mark }),
  ] }]
  expect(renderPoint(extensions, 'page.aside', h('i', null, 'base'))).toContain('<strong>SEO</strong>')
  expect(renderPoint(extensions, 'page.title', h('i', null, 'Title'))).toContain('<section><i>Title</i></section>')
  expect(renderPoint(extensions, 'field.control', h('i', null, 'old'))).not.toContain('old')
})

test('inspector target marking annotates a direct host element without adding a wrapper', () => {
  const markup = renderPoint([], 'page.title', h('h1', { className: 'title' }, 'Article'))
  expect(markup).toBe('<h1 class="title" data-dashboard-inspector-target="page.title">Article</h1>')
  expect(renderPoint([], 'page.toolbar', h('div', null, 'Actions')))
    .toBe('<div data-dashboard-inspector-target="page.toolbar">Actions</div>')
})

test('moves a built-in renderer from its source to the destination and suppresses the source', () => {
  const extensions = [{ id: 'app', plan: [entry('publish', 'move', { target: 'editor.publish', to: 'page.toolbar' })] }]
  const renderTarget = (target) => target === 'editor.publish' ? h('button', null, 'Publish') : null
  expect(renderPoint(extensions, 'editor.publish', h('button', null, 'Publish'))).not.toContain('Publish')
  expect(renderPoint(extensions, 'page.toolbar', null, {}, { renderTarget })).toContain('<button>Publish</button>')
})

test('configures and removes targets, and explicit Slot resolves a plan under automatic=false', () => {
  const Configure = ({ children }) => h('aside', { 'data-configured': 'yes' }, children)
  const extensions = [{ id: 'app', plan: [
    entry('configure', 'configure', { target: 'page.body', component: Configure }),
    entry('remove', 'remove', { target: 'page.aside' }),
    entry('zone', 'zone', { target: 'page.toolbar', component }),
  ] }]
  expect(renderPoint(extensions, 'page.body', h('p', null, 'Body'))).toContain('data-configured="yes"')
  expect(renderPoint(extensions, 'page.aside', h('p', null, 'Aside'))).toBe('')
  const plan = compileDashboardPlan(extensions)
  const explicit = renderToStaticMarkup(h(DashboardExtensionsContext.Provider, { value: extensions },
    h(DashboardPlanContext.Provider, { value: plan },
      h(ExtensionPoint, { name: 'page.toolbar', automatic: false },
        h('div', null, h(ExtensionPoint, { name: 'page.toolbar' }))))))
  expect(explicit).toContain('extension')
})

test('owned contributions can themselves be wrapped, with lazy-safe recursion guards and isolated scopes', () => {
  const panel = { id: 'myBlog', plan: [entry('seo', 'zone', { models: ['articles'] })] }
  const wrapper = { id: 'tools', plan: [entry('highlight', 'wrap', {
    target: 'myBlog.seo', component: ({ children }) => h('mark', null, children, h(ExtensionPoint, { name: 'page.aside' })),
  })] }
  expect(renderPoint([wrapper, panel], 'page.aside', null, { model: 'articles' })).toBe('<mark><b>extension</b></mark>')
  expect(renderPoint([panel], 'page.aside', null, { model: 'articles' })).toBe('<b>extension</b>')
  expect(renderPoint([panel], 'page.aside', null, { model: 'news' })).toBe('')
})

test('rejects invalid scopes, single-element destinations and cyclic moves', () => {
  const compile = (...plan) => compileDashboardPlan([{ id: 'app', plan }])
  expect(() => compile(entry('first', 'zone', { fields: [] }))).toThrow(/scope/)
  expect(() => compile(entry('first', 'zone', { target: 'field.control' }))).toThrow(/zone/)
  expect(() => compile(entry('first', 'move', { to: 'editor.save', component }))).toThrow(/zone/)
  expect(() => compile(entry('forward', 'move', { component }), entry('back', 'move', {
    target: 'page.toolbar', to: 'page.aside', component,
  }))).toThrow(/Dashboard target cycle .*app\.forward.*app\.back/)
})

test('reports misspelled built-in anchors and moves without a renderer before rendering', () => {
  expect(() => compileDashboardPlan([{ id: 'app', plan: [entry('publish', 'move', {
    target: 'editor.pubish', to: 'page.toolbar',
  })] }])).toThrow(/editor\.pubish.*app\.publish/)
  expect(() => compileDashboardPlan([{ id: 'app', plan: [entry('publish', 'move', {
    target: 'page.title', to: 'page.toolbar',
  })] }])).toThrow(/page\.title has no built-in renderer/)
})

test('a schema field filter follows the current form path across locales without matching another group', () => {
  const plan = compileDashboardPlan([{ id: 'editorial', plan: [
    entry('slug', 'replace', { target: 'field.control', fields: ['slug'], component }),
  ] }])
  for (const field of ['shared.slug', 'translations.l1.slug', 'translations.l2.slug']) {
    expect(selectDashboardPlan(plan, 'field.control', { field, schemaField: 'slug' })).toHaveLength(1)
  }
  expect(selectDashboardPlan(plan, 'field.control', { field: 'shared.seo.slug', schemaField: 'seo.slug' })).toHaveLength(0)
})

test('a concrete locale replacement cannot silently shadow another owner’s schema replacement', () => {
  const replacement = field => entry('slug', 'replace', { target: 'field.control', fields: [field], component })
  const plan = compileDashboardPlan([
    { id: 'editorial', plan: [replacement('slug')] },
    { id: 'app', plan: [replacement('translations.l1.slug')] },
  ])
  expect(() => selectDashboardPlan(plan, 'field.control', { field: 'translations.l1.slug', schemaField: 'slug' }))
    .toThrow(/field.control.*(editorial.slug.*app.slug|app.slug.*editorial.slug)/)
})
