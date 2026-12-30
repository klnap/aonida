import { bindMutation } from '../api/facades.js'
import { operationSchema } from './form.js'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { Composer, Composition, FieldContent, Layout, Main, Field, Fields, Group, ArrayField, Tabs } from './composer.js'

const fields = [
  { name: 'title', path: 'title', type: 'text' },
  { name: 'secret', type: 'text', admin: { hidden: true } },
  { name: 'author', path: 'author', type: 'group', fields: [{ name: 'name', path: 'name', type: 'text' }] },
  { name: 'photos', type: 'array' },
]
function compose(body) {
  const renderField = field => h(FieldContent, { name: field.name, key: field.name }, h('span', null, field.name))
  return render(h(Composition.Provider, { value: body }, h(Composer, { fields, renderField }, 'native')))
}

test('declarative and JSX content share field resolution, layout and hidden metadata', () => {
  const output = compose(h(Main, null, h(Fields, { names: ['title', 'secret'] })))
  expect(output).toBe(compose(h(Layout, { config: { main: ['title', 'secret'] } })))
  expect(output).toContain('title')
  expect(output).not.toContain('secret')
  expect(compose(h(Fields))).toBe('native')
  expect(() => compose(h(Field, { name: 'missing' }))).toThrow('Unknown form field')
})

test('custom fields retain a native renderer and groups bind a nested path', () => {
  const body = h(Field, { name: 'title', render: ({ renderDefault }) => h('b', null, renderDefault()) })
  expect(compose(body)).toBe('<b><span>title</span></b>')
  expect(compose(h(Group, { name: 'author' }, h(Field, { name: 'name' })))).toContain('author.name')
  expect(compose(h(ArrayField, { name: 'photos' }))).toContain('photos')
  expect(() => compose(h(ArrayField, { name: 'title' }))).toThrow('Expected array')
})

test('tabs retain inactive fields and expose tab controls', () => {
  const result = compose(h(Tabs, null, h(Tabs.Item, { label: 'Content' }, 'One'), h(Tabs.Item, { label: 'Metadata' }, 'Two')))
  expect(result).toContain('role="tablist"')
  expect(result).toContain('Two')
})

test('operation editors consume the generated descriptor after separating the hook', () => {
  const { use, ...operation } = bindMutation({ name: 'loans.extend', idempotent: false, fields: [
    { name: 'reason', type: 'string', required: true },
    { name: 'approved', type: 'boolean', required: false },
    { name: 'version', type: 'number', required: true },
    { name: 'delivery', type: 'string', required: true, choices: ['courier', 'collection'] },
  ] })
  expect(use).toBeTypeOf('function')
  expect(operationSchema(operation).fields.map(field => [field.type, field.required]))
    .toEqual([['text', true], ['checkbox', false], ['number', true], ['select', true]])
  expect(operationSchema(operation).fields[3]).toMatchObject({
    path: 'delivery', dataType: 'string',
    options: [{ label: 'courier', value: 'courier' }, { label: 'collection', value: 'collection' }],
  })
})

test('operation groups retain nested inputs and shipment constraints', () => {
  const operation = bindMutation({ name: 'orders.dispatch', idempotent: true, fields: [
    { name: 'packages', type: 'number', required: true, min: 1, max: 100, step: 1 },
    { name: 'date', type: 'string', required: true, format: 'date' },
    { name: 'carrier', type: 'object', required: true, fields: [
      { name: 'reference', type: 'string', required: true, minLength: 4, maxLength: 32 },
    ] },
  ] })
  expect(operationSchema(operation).fields).toMatchObject([
    { name: 'packages', type: 'number', min: 1, max: 100, step: 1 },
    { name: 'date', type: 'date', dataType: 'string' },
    { name: 'carrier', type: 'group', fields: [
      { name: 'reference', path: 'reference', type: 'text', minLength: 4, maxLength: 32 },
    ] },
  ])
})
