// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { expect, test } from 'vite-plus/test'
import { EditorProvider, EditorStore, useEditor, validateStandardSchema, type EditorSnapshot, type EditorForm } from './editor-api.js'

function makeSnapshot() {
  let formStore: EditorForm['store'] | undefined
  function FormFixture() { formStore = useForm(); return null }
  renderToStaticMarkup(createElement(FormFixture))
  const store = formStore
  if (!store) throw new Error('RHF fixture was not initialized')
  const form: EditorForm = { store, validate: schema => validateStandardSchema(schema, store.getValues()) }
  return {
  id: 'article-1', model: { id: 'article', label: 'Article', localization: 'none', singleton: false, publishing: true, fields: [] },
  status: 'saved', version: 3, form, isDirty: false, isValid: true,
  isSaving: false, isPublishing: false, canSave: true, canPublish: true, canUnpublish: false, canDiscardDraft: false, canDelete: false,
  canDuplicate: true, canRestore: false,
  save: async () => ({ id: 'article-1', createdAt: '', updatedAt: '', version: 3 }), publish: async () => true,
  unpublish: async () => undefined, discardDraft: async () => undefined, duplicate: async () => undefined,
  delete: async () => undefined, restore: async () => undefined,
  } satisfies EditorSnapshot
}

test('editor store only notifies subscribers when its snapshot changes', () => {
  const store = new EditorStore(makeSnapshot())
  let notifications = 0
  store.subscribe(() => notifications++)
  store.update(store.getSnapshot())
  expect(notifications).toBe(0)
  store.update({ isDirty: true, status: 'dirty' })
  expect(notifications).toBe(1)
  expect(store.getSnapshot().isDirty).toBe(true)
})

test('Standard Schema adapter returns values or the original issues', async () => {
  const valid = { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value: String(value) }) } }
  const invalid = { '~standard': { version: 1 as const, vendor: 'test', validate: () => ({ issues: [{ message: 'Required', path: ['title'] }] }) } }
  await expect(validateStandardSchema(valid, 'title')).resolves.toEqual({ values: 'title' })
  await expect(validateStandardSchema(invalid, {})).resolves.toEqual({ errors: [{ message: 'Required', path: ['title'] }] })
})

test('useEditor selects independently and observes a changed selector on the same snapshot', async () => {
  const store = new EditorStore(makeSnapshot())
  const host = document.createElement('div')
  const root = createRoot(host)
  let renders = 0
  function Consumer({ selector }: { selector: (value: EditorSnapshot) => string | boolean }) {
    renders++
    const value = useEditor(selector)
    return createElement('span', null, String(value))
  }
  const selector = (value: EditorSnapshot) => value.isDirty
  await act(async () => { root.render(createElement(EditorProvider, { store }, createElement(Consumer, { selector }))) })
  expect(host.textContent).toBe('false')
  const initialRenders = renders
  await act(async () => { store.update({ status: 'dirty' }) })
  expect(renders).toBe(initialRenders)
  await act(async () => { store.update({ isDirty: true }) })
  expect(host.textContent).toBe('true')
  expect(renders).toBe(initialRenders + 1)
  await act(async () => { root.render(createElement(EditorProvider, { store }, createElement(Consumer, { selector: value => value.status }))) })
  expect(host.textContent).toBe('dirty')
  await act(async () => { root.unmount() })
})

test('EditorProvider supplies its snapshot to server rendered consumers', () => {
  function Consumer() { return createElement('span', null, useEditor(editor => editor.id)) }
  expect(renderToStaticMarkup(createElement(EditorProvider, { store: new EditorStore(makeSnapshot()) }, createElement(Consumer))))
    .toBe('<span>article-1</span>')
})

test('the active form validates its current values using Zod Standard Schema', async () => {
  const { form } = makeSnapshot()
  const schema = z.object({ title: z.string().trim().min(1) })
  expect((await form.validate(schema)).errors?.[0]?.path).toEqual(['title'])
  form.store.reset({ title: '  Book  ' })
  expect((await form.validate(schema)).values?.title).toBe('Book')
})

test('handleSubmit preserves the declared input type without a resolver', async () => {
  const { form } = makeSnapshot()
  form.store.reset({ title: 'Book' })
  const titles: string[] = []
  await form.store.handleSubmit(values => {
    if (typeof values.title === 'string') titles.push(values.title)
  })()
  expect(titles).toEqual(['Book'])
})
