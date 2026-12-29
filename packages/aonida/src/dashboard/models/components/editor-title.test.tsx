// @vitest-environment jsdom
import { act, Profiler } from 'react'
import { createRoot } from 'react-dom/client'
import { FormProvider, useForm, type FieldValues, type UseFormReturn } from 'react-hook-form'
import { expect, test } from 'vite-plus/test'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import { EditorTitle } from './editor-title.js'

test('the header follows only the authorized title in the current editor scope', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const workspace: LocalizationWorkspace = {
    id: 'article', shared: {}, hasSharedChanges: false, sourceLocale: 'pl',
    locales: ['pl', 'en'].map(locale => ({
      locale, values: {}, status: 'draft', published: false, started: true, required: 0, complete: 0, issues: [],
    })),
  }
  let store!: UseFormReturn
  let renders = 0
  function Editor({ locale, shared, denied, flat }: {
    locale?: string; shared?: boolean; denied?: boolean; flat?: boolean
  }) {
    store = useForm<FieldValues>({ defaultValues: {
      title: 'Initial', shared: { title: 'Shared' },
      translations: { l0: { title: 'Polski' }, l1: { title: 'English' } },
    } })
    const model: DashboardModel = { id: 'articles', publishing: true, singleton: false, localization: 'field', label: 'Article', titleField: 'title',
      fields: denied ? [] : [{ name: 'title', path: 'title', type: 'text', dataType: 'string', required: false, localized: !shared }] }
    return <FormProvider {...store}>
      <Profiler id="heading" onRender={() => { renders++ }}>
        <EditorTitle model={model} locale={locale} workspace={flat ? undefined : workspace} />
      </Profiler>
    </FormProvider>
  }
  try {
    await act(async () => root.render(<Editor flat />))
    expect(element.textContent).toBe('Initial')
    const before = renders
    await act(async () => store.setValue('body', 'Unrelated'))
    expect(renders).toBe(before)
    await act(async () => store.setValue('title', 'Typing'))
    expect(element.textContent).toBe('Typing')
    await act(async () => store.setValue('title', '  '))
    expect(element.textContent).toBe('Article')
    await act(async () => root.render(<Editor locale="en" />))
    expect(element.textContent).toBe('English')
    await act(async () => store.setValue('translations.l0.title', 'Nowy'))
    expect(element.textContent).toBe('English')
    await act(async () => root.render(<Editor />))
    expect(element.textContent).toBe('Nowy')
    await act(async () => root.render(<Editor locale="missing" />))
    expect(element.textContent).toBe('Article')
    await act(async () => root.render(<Editor shared />))
    expect(element.textContent).toBe('Shared')
    await act(async () => root.render(<Editor denied />))
    expect(element.textContent).toBe('Article')
  } finally { await act(async () => root.unmount()) }
})
