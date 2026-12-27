import { EditorFormProvider, useEditorForm } from './editor-form.js'
import { bindMutation } from '../api/facades.js'
import { operationSchema } from './form.js'
import { Page } from '../layouts/page.js'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { Composer, Composition, FieldContent, Layout, Field, Fields, Group, ArrayField, Tabs } from './composer.js'

const fields = [
  { name: 'title', path: 'title', type: 'text' },
  { name: 'secret', type: 'text', admin: { hidden: true } },
  { name: 'author', path: 'author', type: 'group', fields: [{ name: 'name', path: 'name', type: 'text' }] },
  { name: 'photos', type: 'array' },
]
function compose(body) {
  const renderField = field => h(FieldContent, { field, disabled: false, key: field.name }, h('span', null, field.name))
  function Host() {
    const form = useEditorForm({})
    return h(EditorFormProvider, { form }, h(Composition.Provider, { value: body },
      h(Composer, { fields, renderField }, 'native')))
  }
  return render(h(Host))
}

test('declarative and JSX content share field resolution, layout and hidden metadata', () => {
  const output = compose(h(Page, null, h(Page.Main, null, h(Fields, { names: ['title', 'secret'] }))))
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

test('operation editors consume the generated descriptor after separating the hook', async () => {
  const { use, ...operation } = bindMutation({ name: 'loans.extend', idempotent: false, fields: [
    { name: 'reason', type: 'string', required: true },
    { name: 'approved', type: 'boolean', required: false },
    { name: 'version', type: 'number', required: true },
  ] })
  expect(use).toBeTypeOf('function')
  expect(operationSchema(operation).fields.map(field => [field.type, field.required]))
    .toEqual([['text', true], ['checkbox', false], ['number', true]])
})

test('the aside is a sibling of the tabbed main and renders its field once', () => {
  const main = [{ tabs: [{ label: 'Story', fields: ['title'] }, { label: 'Details', fields: ['photos'] }] }]
  const output = compose(h(Layout, { config: { main, aside: ['author'] } }))
  expect(output).toMatch(/data-slot="page-main".*role="tablist".*<\/div><aside data-slot="page-aside"/)
  expect(output.split('<aside')[0]).not.toContain('author')
  expect(output.match(/<span>author<\/span>/g)).toHaveLength(1)
  expect(compose(h(Layout, { config: { main, aside: [] } }))).not.toContain('<aside')
})
