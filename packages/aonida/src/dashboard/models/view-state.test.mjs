import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { useForm as useStore, FormProvider } from 'react-hook-form'
import { expect, test } from 'vite-plus/test'
import { DetailState, ListState, EditorState, useListView, useDetailView, useForm, useField } from './view-state.js'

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
      const store = useStore({ defaultValues: { title: 'Article', id: 'existing' } })
      return h(FormProvider, store, h(EditorState.Provider, { value }, h(Consumer, { store })))
    }
    function Consumer({ store }) {
      const form = useForm()
      const title = useField('title')
      const id = useField('id')
      expect(form.values.title).toBe(title.value)
      expect(title.required).toBe(true)
      expect(title.readOnly).toBe(locked)
      const write = {}
      const stop = store.subscribe({ formState: { values: true }, callback: ({ values }) => Object.assign(write, values) })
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
  const { FieldState } = await import('./view-state.js')
  const field = { name: 'translations.l1.title', readOnly: true }
  function Consumer() {
    const title = useField('title')
    expect(title.value).toBe('Localized')
    expect(title.readOnly).toBe(true)
    return null
  }
  function Host() {
    const store = useStore({ defaultValues: { translations: { l1: { title: 'Localized' } } } })
    return h(FormProvider, store,
      h(EditorState.Provider, { value: { model: { fields: [] } } },
        h(FieldState.Provider, { value: { field, disabled: false } }, h(Consumer))))
  }
  render(h(Host))
})
