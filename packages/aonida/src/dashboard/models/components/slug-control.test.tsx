// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { FormProvider, useForm, type FieldValues, type UseFormReturn } from 'react-hook-form'
import { expect, test, vi } from 'vite-plus/test'
import { SlugControl } from './slug-control.js'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

test('slugs follow their sibling until manual input and resume only on explicit regeneration', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  let store!: UseFormReturn
  function Editor({ disabled = false }) {
    store = useForm<FieldValues>({ defaultValues: { rows: [{ title: '', slug: '' }, { title: 'Existing', slug: 'permalink' }] } })
    return <FormProvider {...store}>{[0, 1].map(index =>
      <SlugControl key={index} name={`rows.${index}.slug`} source="title" disabled={disabled}
        placeholder={undefined} inputProps={{ id: 'slug-' + index }} />,
    )}</FormProvider>
  }
  const title = (value: string) => act(async () => store.setValue('rows.0.title', value))
  try {
    await act(async () => root.render(<Editor />))
    await title('Café menu')
    expect(store.getValues('rows.0.slug')).toBe('cafe-menu')
    await act(async () => store.setValue('rows.1.title', 'Changed'))
    expect(store.getValues('rows.1.slug')).toBe('permalink')
    const input = element.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'custom')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await title('Another title')
    expect(store.getValues('rows.0.slug')).toBe('custom')
    await act(async () => element.querySelector('button')!.click())
    expect(store.getValues('rows.0.slug')).toBe('another-title')
    await title('Latest')
    expect(store.getValues('rows.0.slug')).toBe('latest')
    await act(async () => root.render(<Editor disabled />))
    await title('Read only')
    expect(store.getValues('rows.0.slug')).toBe('latest')
  } finally { await act(async () => root.unmount()) }
})
