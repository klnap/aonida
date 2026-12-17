import { expect, test } from 'vite-plus/test'
import { isActionAvailable, registerDashboardExtensions } from './dashboard-actions.js'

const component = () => null
const action = {
  id: 'review',
  label: 'modules.editor.review',
  run: () => {},
  shortcut: 'Mod+Shift+Q',
}
const extension = { id: 'editor', actions: [action] }

test('document actions recheck write authority and the current locale before every invocation', () => {
  const seen = []
  const rule = {
    contexts: ['document'],
    requires: 'write',
    available: (ctx) => {
      seen.push(ctx.locale)
      return ctx.locale === 'pl' && ctx.stage === 'draft'
    },
  }
  const context = { surface: 'document', stage: 'draft', locale: 'pl', canWrite: true }
  expect(isActionAvailable(rule, context)).toBe(true)
  expect(isActionAvailable(rule, { ...context, canWrite: false })).toBe(false)
  expect(isActionAvailable(rule, { ...context, surface: 'collection' })).toBe(false)
  expect(isActionAvailable(rule, { ...context, stage: 'published' })).toBe(false)
  expect(isActionAvailable(rule, { ...context, locale: 'en' })).toBe(false)
  expect(seen).toEqual(['pl', 'pl', 'en'])
  expect(isActionAvailable({}, { ...context, canWrite: false })).toBe(true)
})

test('global shortcut registration protects selection commands and prevents direct write bindings', () => {
  const register = (changes) =>
    registerDashboardExtensions([{ ...extension, actions: [{ ...action, ...changes }] }])
  for (const shortcut of ['Mod+Shift+B', 'Mod+Shift+D', 'Mod+Shift+R', 'Mod+S'])
    expect(() => register({ shortcut })).toThrow(/shortcut/)
  expect(() => register({ requires: 'write' })).toThrow(/shortcut/)
  expect(() =>
    registerDashboardExtensions([
      extension,
      { id: 'proof', actions: [{ ...action, label: 'modules.proof.review' }] },
    ]),
  ).toThrow(/shortcut/)
  expect(register({ requires: 'write', shortcut: undefined })).toHaveLength(1)
})

test('two modules can customize different models but cannot silently replace an existing editor or page', () => {
  const base = {
    ...extension,
    views: { document: component },
    modelViews: { post: { document: component } },
    columns: [{ model: 'post', field: 'author', component }],
    pages: [{ id: 'review', path: 'review' }],
    fields: [{ type: 'money', component }],
  }
  const register = (extra) => registerDashboardExtensions([base, { id: 'proof', ...extra }])
  expect(
    register({
      modelViews: { book: { document: component } },
      columns: [{ model: 'book', field: 'author', component }],
    }),
  ).toHaveLength(2)
  for (const [changes, reason] of [
    [{ views: base.views }, /view/],
    [{ modelViews: base.modelViews }, /post.document/],
    [{ columns: base.columns }, /post.author/],
    [{ pages: [{ id: 'proof', path: 'review' }] }, /page/],
    [{ pages: [{ id: 'review', path: 'proof' }] }, /page/],
    [{ fields: base.fields }, /money/],
  ])
    expect(() => register(changes)).toThrow(reason)
})

test('contributions must belong to their module and supply callable handlers before registration', () => {
  const widget = { id: 'review.summary', zone: 'document.aside', component }
  const register = (extra) => registerDashboardExtensions([{ ...extension, ...extra }])
  expect(
    register({ widgets: [widget], inspector: { id: 'editor', inspect: () => [] } }),
  ).toHaveLength(1)
  for (const [changes, reason] of [
    [{ actions: [{ ...action, label: 'modules.foreign.review' }] }, /contribution/],
    [{ actions: [{ ...action, run: null }] }, /handler/],
    [{ routes: [{ id: 'review', label: action.label, component, available: true }] }, /route/],
    [{ inspector: { id: 'foreign', inspect: () => [] } }, /namespace/],
    [{ widgets: [widget, widget] }, /widget/],
    [{ widgets: [{ ...widget, order: Infinity }] }, /widget/],
    [{ widgets: [{ ...widget, zone: 'document' }] }, /widget/],
  ])
    expect(() => register(changes)).toThrow(reason)
})
