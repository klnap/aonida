import { useEditorForm, EditorFormProvider } from './editor-form.js'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { DetailState, ListState, useListView, useDetailView, useForm, useField } from './view-state.js'

test('views require a host and return its exact data without fetching', () => {
  for (const [hook, Context] of [[useListView, ListState], [useDetailView, DetailState]]) {
    const value = {}
    function Consumer() { expect(hook()).toBe(value); return null }
    expect(() => render(h(Consumer))).toThrow('requires a parent view')
    render(h(Context.Provider, { value }, h(Consumer)))
  }
})

test('custom fields inherit values and preserve read-only and lease restrictions', () => {
  for (const locked of [false, true]) {
    const value = { locked, model: { fields: [{ name: 'title', required: true }, { name: 'id', admin: { readOnly: true } }] } }
    function Host() {
      const store = useEditorForm({ defaultValues: { title: 'Article', id: 'existing' } })
      return h(EditorFormProvider, { form: store, view: value }, h(Consumer, { store }))
    }
    function Consumer({ store }) {
      const form = useForm()
      const title = useField('title')
      const id = useField('id')
      expect(form.values.title).toBe(title.value)
      expect(title.required).toBe(true)
      expect(title.readOnly).toBe(locked)
      const write = {}
      const stop = store.observe(values => Object.assign(write, values))
      title.setValue('Changed')
      id.setValue('other')
      stop()
      expect(write).toEqual(locked ? {} : { title: "Changed", id: "existing" })
      return null
    }
    render(h(Host))
  }
})

test('custom fields resolve the active locale and respect compiled read-only fields', async () => {
  const { Composer, Composition, Field, FieldContent } = await import('./composer.js')
  const field = { name: 'translations.l1.title', readOnly: true }
  function Consumer() {
    const title = useField('title')
    expect(title.value).toBe('Localized')
    expect(title.readOnly).toBe(true)
    return null
  }
  function Host() {
    const store = useEditorForm({ defaultValues: { translations: { l1: { title: 'Localized' } } } })
    const view = { model: { fields: [] } }
    const body = h(Field, { name: 'title', render: () => h(Consumer) })
    return h(EditorFormProvider, { form: store, view },
      h(Composition.Provider, { value: body }, h(Composer, {
        fields: [{ name: 'title' }], renderField: () => h(FieldContent, { field, disabled: false }),
      })))
  }
  render(h(Host))
})
