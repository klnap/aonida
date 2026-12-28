import { Dashboard, normalizeDashboardPlanDeclarations } from './dashboard-config.js'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { DashboardExtensionsContext, registerDashboardExtensions } from '../extensions/dashboard-actions.js'
import { InjectionZone, SlotAccess } from '../extensions/injection-zone.js'
import { bindDashboardModules, visibleExtensions, positionEntries, slotRegistry } from '../extensions/slots.js'

const component = () => 'A'
const slot = 'module.inventory.audit'
const owner = Dashboard({ id: 'inventory', ownsSlots: [slot] })
const loans = Dashboard({ id: 'loans', dependencies: ['inventory'], slots: {
  [slot]: [
    { id: 'first', component, permission: 'loans:read', model: 'item', after: 'loans.second', order: 1 },
    { id: 'second', component: () => 'B', order: 2 },
  ],
  'sidebar.footer': component,
} })

test('slot compilation validates ownership, dependencies and stable identity', () => {
  expect(() => registerDashboardExtensions([loans])).toThrow(/dependency/)
  expect(() => registerDashboardExtensions([owner, { ...loans, dependencies: [] }])).toThrow(/dependency/)
  expect(() => registerDashboardExtensions([{ ...owner, id: 'fake' }])).toThrow(/ownership/)
  expect(() => registerDashboardExtensions([owner, { ...loans, widgets: [{ id: 'first', zone: slot, component }] }])).toThrow(/duplicate/)
})

test('relative constraints, optional targets, stable ties and diagnostics', () => {
  expect(positionEntries([{ id: 'c' }, { id: 'b', before: '?missing' }, { id: 'a', order: 3 }]).map(x => x.id)).toEqual(['a', 'b', 'c'])
  expect(() => positionEntries([{ id: 'a', after: 'missing' }])).toThrow(/missing/)
  expect(() => positionEntries([{ id: 'a', after: 'b' }, { id: 'b', after: 'a' }])).toThrow(/cycle/)
})

test('empty slots, host overrides, permissions and model scoping reuse the compiled registry', () => {
  const render = (overrides = {}, permissions = [], model = 'item', name = slot) => {
    const registered = registerDashboardExtensions([owner, loans], overrides)
    expect(slotRegistry(registered)).toBe(slotRegistry(registered))
    return renderToStaticMarkup(h(DashboardExtensionsContext.Provider, { value: registered },
      h(SlotAccess.Provider, { value: { permissions } }, h(InjectionZone, { name, context: { model } }))))
      .replace(/<!--.*?-->/g, '')
  }
  expect(render()).toBe('B')
  expect(render({}, ['loans:read'])).toBe('BA')
  expect(render({}, ['loans:read'], 'other')).toBe('B')
  expect(render({ 'loans.second': { component: () => 'C' } })).toBe('C')
  expect(render({ 'loans.first': false })).toBe('B')
  expect(render({}, [], '', 'sidebar.footer')).toBe('A')
  expect(render({}, [], '', 'empty.slot')).toBe('')
})

test('host binds dependencies and runtime filtering preserves compiled order without disabled owners', () => {
  expect(() => bindDashboardModules([loans], {})).toThrow(/Unknown/)
  expect(() => registerDashboardExtensions(bindDashboardModules([loans, owner], { loans: [], inventory: [] }))).toThrow(/dependency/)
  const all = registerDashboardExtensions(bindDashboardModules([loans, owner], { loans: ['inventory'], inventory: [] }), { 'loans.second': false })
  expect(slotRegistry(visibleExtensions(all, ['loans'])).has(slot)).toBe(false)
  expect(slotRegistry(visibleExtensions(all, ['loans', 'inventory'])).get(slot)).toHaveLength(1)
})

test('disabled owners cannot affect active widget ordering through hidden anchors', () => {
  const extensions = [
    { id: 'inventory', module: 'inventory', widgets: [{ id: 'anchor', zone: 'sidebar.footer', component, order: 50 }] },
    { id: 'alpha', widgets: [{ id: 'first', zone: 'sidebar.footer', component, order: 10 }] },
    { id: 'beta', widgets: [{ id: 'after', zone: 'sidebar.footer', component: () => 'B', after: 'inventory.anchor', order: 20 }] },
    { id: 'gamma', widgets: [{ id: 'last', zone: 'sidebar.footer', component, order: 30 }] },
  ]
  const visible = visibleExtensions(extensions)
  expect(slotRegistry(visible).get('sidebar.footer').map(item => item.identity)).toEqual([
    'alpha.first', 'beta.after', 'gamma.last',
  ])
})

test('normalizes the public shorthand and rejects ambiguous operation declarations', () => {
  expect(normalizeDashboardPlanDeclarations([
    { name: 'seo', zone: 'page.aside', models: ['articles'], component },
    { name: 'publish', move: 'editor.publish', to: 'page.toolbar' },
  ])).toMatchObject([
    { id: 'seo', operation: 'zone', target: 'page.aside', models: ['articles'] },
    { id: 'publish', operation: 'move', target: 'editor.publish', to: 'page.toolbar' },
  ])
  expect(() => normalizeDashboardPlanDeclarations([{ name: 'invalid' }])).toThrow(/exactly one/)
  expect(() => normalizeDashboardPlanDeclarations([{ name: 'invalid', zone: 'page.aside', remove: 'page.body' }])).toThrow(/exactly one/)
})
