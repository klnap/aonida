// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, use, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { FormProvider, useForm } from 'react-hook-form'
import { expect, test, vi } from 'vite-plus/test'
import { EditorRuleInspector, EditorRuleTrace, EditorSaveInspector, ruleObservations, saveObservations } from './autosave.js'
import { InspectorRules, InspectorSaves, SaveInspectorScope } from './save-inspector.js'
import { DocumentEditor, FieldRenderer } from './model-form.js'

vi.mock('../../components/ui/combobox.js', () => ({ Combobox: {
  Root: ({ onOpenChange, value }: { onOpenChange: (open: boolean) => void; value?: { label: string } }) =>
    <button data-options type="button" onClick={() => onOpenChange(true)}>{value?.label}</button>,
  Trigger: () => null, Content: () => null, Input: () => null, Empty: () => null,
  List: () => null, Collection: () => null, Item: () => null,
} }))

vi.mock('../../components/dashboard-prompt.js', () => ({ useDashboardPrompt: () => async () => false }))
vi.mock('../../components/dashboard-toast.js', () => ({ useDashboardToast: () => ({ error() {}, info() {}, success() {} }) }))
vi.mock('../../extensions/dashboard-views.js', () => ({ useRichTextFeatures: () => undefined, useRichTextFeatureLoader: () => async () => undefined }))

vi.mock('../../extensions/model-contributions.js', () => ({
  useModelContributions: (owner: string) => owner === 'comments' ? { commentAnchorKey: () => 'title', commentQueryKey: () => [], documentCommentTarget: () => ({}), parseCommentLink: () => undefined } : {
    integrityFieldKey: () => undefined, revisionScopes: () => [], revisionChanges: () => [], revisionValue: (value: unknown) => value, workspaceValues: () => ({}),
  },
  useOptionalModelContributions: () => undefined,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({
    t: (key: string, values: { phase?: string; id?: number } = {}) => values.phase ?? (values.id === undefined ? key : `${key}:${values.id}`),
    i18n: { language: 'en' },
}) }))
vi.mock('@tanstack/react-router', () => ({ useLocation: ({ select }: { select: (location: { href: string }) => unknown }) => select({ href: '/' }), useBlocker: () => undefined }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('closing inspection releases history without remounting the editor or retaining detached writes', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const trace = saveObservations()
  let mounts = 0
  function Editor() {
    const register = use(EditorSaveInspector!)
    useEffect(() => { mounts++; return register?.(trace) }, [register])
    return null
  }
  const render = (open: boolean, mounted = true) => act(async () => root.render(
    <SaveInspectorScope>{mounted && <Editor />}{open && <InspectorSaves />}</SaveInspectorScope>,
  ))
  try {
    await render(false)
    trace.record('sending', 3)
    await render(true)
    expect(element.querySelectorAll('li')).toHaveLength(0)
    await act(async () => trace.record('sending', 4))
    expect(element.querySelector('li')?.textContent).toBe('sending')
    await render(false)
    expect(trace.snapshot()).toEqual([])
    await render(true)
    expect(mounts).toBe(1)
    await render(true, false)
    expect(element.querySelector('details')).toBeNull()
    trace.record('acknowledged', 5)
    expect(trace.snapshot()).toEqual([])
  } finally {
    await act(async () => root.unmount())
  }
})

test('field rule traces are opt-in and released when the Inspector closes', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const trace = ruleObservations()
  function Editor() {
    const register = use(EditorRuleInspector!)
    useEffect(() => register?.(trace), [register])
    return null
  }
  const event = { path: 'body.title', kind: 'required' as const, owner: 'article', rule: 'requiredWhen', dependencies: ['enabled'], result: 'required', rowIdentity: 'itm_00000000000000000000000000' }
  const render = (open: boolean, mounted = true) => act(async () => root.render(
    <SaveInspectorScope>{mounted && <Editor />}{open && <InspectorRules />}</SaveInspectorScope>,
  ))
  try {
    trace.record(event)
    expect(trace.snapshot()).toEqual([])
    await render(true)
    await act(async () => trace.record(event))
    expect(element.querySelector('li')?.textContent).toContain('body.title · required · article · requiredWhen · enabled · required · itm_00000000000000000000000000')
    await render(false)
    expect(trace.snapshot()).toEqual([])
    trace.record(event)
    expect(trace.snapshot()).toEqual([])
  } finally {
    await act(async () => root.unmount())
  }
})

test('a hidden field does not report a skipped read-only rule as editable', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const trace = ruleObservations()
  let unsubscribe = () => {}
  let reveal!: () => void
  function Editor() {
    const form = useForm({ defaultValues: { enabled: false, locked: true, title: 'Private draft' } })
    reveal = () => form.setValue('enabled', true)
    return <EditorRuleTrace.Provider value={trace}><FormProvider {...form}>
      <FieldRenderer field={{
        name: 'title', path: 'title', label: 'Title', type: 'text', dataType: 'string',
        required: false, localized: false,
        admin: {
          condition: { field: 'enabled', equals: true },
          readOnly: { field: 'locked', equals: true },
        },
      }} disabled={false} modelId="articles" client={{} as never} />
    </FormProvider></EditorRuleTrace.Provider>
  }
  try {
    await act(async () => root.render(<Editor />))
    expect(element.querySelector('#field-title')).toBeNull()
    expect(trace.snapshot()).toEqual([])
    unsubscribe = trace.subscribe(() => {})
    expect(trace.snapshot()[0]).toMatchObject({ kind: 'visibility', owner: 'articles', dependencies: ['enabled'], result: 'hidden' })
    expect(trace.snapshot().at(-1)).toMatchObject({ kind: 'readOnly', result: 'skipped:hidden' })
    await act(async () => reveal())
    const title = element.querySelector<HTMLInputElement>('#field-title')
    expect(title?.disabled).toBe(true)
    expect(title?.value).toBe('Private draft')
    expect(trace.snapshot().at(-1)).toMatchObject({ kind: 'readOnly', result: 'read-only' })
    expect(JSON.stringify(trace.snapshot())).not.toContain('Private draft')
  } finally {
    unsubscribe()
    await act(async () => root.unmount())
  }
})

test('computed field inspection identifies server ownership without recording its displayed value', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const trace = ruleObservations()
  let close: (() => void) | undefined
  function Editor() {
    const form = useForm({ defaultValues: { total: 'Sensitive computed result' } })
    return <EditorRuleTrace.Provider value={trace}><FormProvider {...form}>
      <FieldRenderer field={{
        name: 'total', path: 'total', label: 'Total', type: 'computed', dataType: 'string',
        required: false, localized: false,
      }} disabled={false} modelId="articles" client={{} as never} />
    </FormProvider></EditorRuleTrace.Provider>
  }
  try {
    await act(async () => root.render(<Editor />))
    close = trace.subscribe(() => {})
    expect(trace.snapshot()).toContainEqual({
      path: 'total', kind: 'computed', owner: 'articles', rule: 'server-computed', dependencies: [], result: 'server-managed',
    })
    expect(JSON.stringify(trace.snapshot())).not.toContain('Sensitive computed result')
  } finally {
    close?.()
    await act(async () => root.unmount())
  }
})

test('opening inspection after a contributor moves shows only the current hidden row', async () => {
  const root = createRoot(document.createElement('div'))
  const trace = ruleObservations()
  const first = { id: 'itm_00000000000000000000000000', scheduled: false, note: 'Private A' }
  const second = { id: 'itm_00000000000000000000000001', scheduled: false, note: 'Private B' }
  let move!: () => void
  function Article() {
    const form = useForm({ defaultValues: { contributors: [first, second] } })
    move = () => form.setValue('contributors', [second, first])
    return <EditorRuleTrace.Provider value={trace}><FormProvider {...form}>
      <FieldRenderer field={{
        name: 'contributors.0.note', path: 'contributors.0.note', type: 'text', dataType: 'string',
        required: false, localized: false, admin: { condition: { field: 'scheduled', equals: true } },
      }} disabled={false} modelId="articles" client={{} as never} />
    </FormProvider></EditorRuleTrace.Provider>
  }
  try {
    await act(async () => root.render(<Article />))
    await act(async () => move())
    const close = trace.subscribe(() => {})
    expect(trace.snapshot()).toEqual([{
      path: 'contributors.[].note', rowIdentity: second.id, kind: 'visibility', owner: 'articles',
      dependencies: ['scheduled'], rule: 'condition', result: 'hidden',
    }])
    close()
    expect(trace.snapshot()).toEqual([])
    await act(async () => root.render(null))
    const reopen = trace.subscribe(() => {})
    expect(trace.snapshot()).toEqual([])
    reopen()
  } finally {
    await act(async () => root.unmount())
  }
})

test('editor rule inspection preserves the required control state, saved payload and write count', async () => {
  type Result = { visible: boolean; required: boolean[]; writes: number; payloads: unknown[]; invalidFields: string[] }
  async function run(inspect: boolean, title = 'Ready'): Promise<Result> {
    const element = document.createElement('div')
    const root = createRoot(element)
    const trace = ruleObservations()
    const payloads: unknown[] = []
    let writes = 0
    let invalidFields: string[] = []
    let submit!: () => Promise<void>
    let enableRequirement!: () => void
    function Editor() {
      const form = useForm({
        defaultValues: { enabled: false, title },
        resolver: values => values.enabled && !values.title
          ? { values: {}, errors: { title: { type: 'required' } } }
          : { values, errors: {} },
      })
      const register = use(EditorRuleInspector!)
      useEffect(() => register?.(trace), [register])
      enableRequirement = () => form.setValue('enabled', true, { shouldValidate: true })
      submit = form.handleSubmit(async values => {
        writes++
        payloads.push(structuredClone(values))
      }, errors => {
        invalidFields = Object.keys(errors)
      })
      return <EditorRuleTrace.Provider value={trace}><FormProvider {...form}>
        <FieldRenderer field={{
          name: 'title', path: 'title', label: 'Title', type: 'text', dataType: 'string',
          required: false, localized: false,
          requiredWhen: { field: 'enabled', equals: true },
        }} disabled={false} modelId="articles" client={{} as never} />
      </FormProvider></EditorRuleTrace.Provider>
    }
    try {
      await act(async () => root.render(
        <SaveInspectorScope>
          {inspect && <InspectorRules />}
          <Editor />
        </SaveInspectorScope>,
      ))
      const control = () => element.querySelector<HTMLInputElement>('#field-title')
      const visible = control() !== null
      const required = [control()?.getAttribute('aria-required') === 'true']
      await act(async () => enableRequirement())
      if (inspect) {
        expect(trace.snapshot().at(-1)).toMatchObject({
          path: 'title', owner: 'articles', rule: 'requiredWhen', dependencies: ['enabled'], result: 'required',
        })
      } else expect(trace.snapshot()).toEqual([])
      required.push(control()?.getAttribute('aria-required') === 'true')
      await act(async () => { await submit() })
      return { visible, required, writes, payloads, invalidFields }
    } finally {
      await act(async () => root.unmount())
    }
  }

  const inspected = await run(true)
  const uninspected = await run(false)
  expect(inspected).toEqual(uninspected)
  expect(inspected).toEqual({ visible: true, required: [false, true], writes: 1, payloads: [{ enabled: true, title: 'Ready' }], invalidFields: [] })

  const inspectedInvalid = await run(true, '')
  const uninspectedInvalid = await run(false, '')
  expect(inspectedInvalid).toEqual(uninspectedInvalid)
  expect(inspectedInvalid).toEqual({ visible: true, required: [false, true], writes: 0, payloads: [], invalidFields: ['title'] })
})

test('real document saves preserve payload, validation state and write count with inspection open', async () => {
  type Result = { required: boolean; writes: number; payloads: unknown[] }
  async function run(inspect: boolean): Promise<Result> {
    const element = document.createElement('div')
    const root = createRoot(element)
    const queries = new QueryClient()
    const payloads: unknown[] = []
    let writes = 0
    let flush!: () => Promise<unknown>
    const model = {
      id: 'articles', label: 'Article', singleton: false, localization: 'none' as const, publishing: false,
      fields: [
        { name: 'enabled', path: 'enabled', label: 'Enabled', type: 'boolean', dataType: 'boolean', required: false, localized: false },
        { name: 'title', path: 'title', label: 'Title', type: 'text', dataType: 'string', required: false, localized: false,
          requiredWhen: { field: 'enabled', equals: true } },
      ],
    }
    const initial = { id: 'doc_1', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z', version: 1, enabled: true, title: 'Ready' }
    const client = {
      recoveryEndpoint: '/api',
      coordinateDocument: async (_model: string, _id: string, input: { paths: readonly (readonly string[])[] }) => ({
        now: '2025-01-01T00:00:00.000Z', participants: [],
        leases: input.paths.map(path => ({ path, key: JSON.stringify(path), mine: true, fence: 'fence_1', expiresAt: '2025-01-01T00:01:00.000Z' })),
      }),
      updateDocument: async (_model: string, _id: string, input: { data: unknown }) => {
        writes++
        const body = structuredClone(input) as { edit?: { clientId?: string } }
        if (body.edit) body.edit.clientId = '<client>'
        payloads.push(body)
        return { document: { ...initial, ...input.data as object, version: writes + 1 } }
      },
    }
    try {
      await act(async () => root.render(<QueryClientProvider client={queries}><SaveInspectorScope>
        {inspect && <InspectorRules />}
        <DocumentEditor model={model as never} client={client as never} document={initial} readOnly={false}
          onDocument={() => {}} onFlushReady={next => { flush = next }} />
      </SaveInspectorScope></QueryClientProvider>))
      const field = element.querySelector<HTMLInputElement>('#field-title')
      const required = field?.getAttribute('aria-required') === 'true'
      if (field) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        for (const value of ['Temporary', 'Ready', 'Edited']) {
          setter?.call(field, value)
          await act(async () => field.dispatchEvent(new Event('input', { bubbles: true })))
          if (value === 'Ready') {
            await act(async () => { await flush() })
            expect(writes).toBe(0)
          }
        }
      }
      await act(async () => { await flush() })
      return { required, writes, payloads }
    } finally {
      await act(async () => root.unmount())
      queries.clear()
    }
  }

  const inspected = await run(true)
  const uninspected = await run(false)
  expect(inspected).toEqual(uninspected)
  expect(inspected.required).toBe(true)
  expect(inspected.writes).toBe(1)
  expect(inspected.payloads).toEqual([{ data: { title: 'Edited' }, expectedVersion: 1, edit: { clientId: '<client>', paths: [['title']], fences: { '["title"]': 'fence_1' }, releaseOnSave: true } }])
})

test('late category options are discarded for the original contributor after a move', async () => {
  const element = document.createElement('div')
  const root = createRoot(element)
  const queries = new QueryClient()
  const trace = ruleObservations()
  const close = trace.subscribe(() => {})
  const first = { id: 'itm_00000000000000000000000000', category: 'A', choice: 'old' }
  const second = { id: 'itm_00000000000000000000000001', category: 'B', choice: 'new' }
  let move!: () => void
  const responses = new Map<string, (items: { label: string; value: string }[]) => void>()
  const client = {
    fieldOptions: (_model: string, _path: string, [category]: string[]) =>
      new Promise(resolve => responses.set(category!, resolve)),
  }
  function Article() {
    const form = useForm({ defaultValues: { contributors: [first, second] } })
    move = () => form.setValue('contributors', [second, first])
    return <QueryClientProvider client={queries}><EditorRuleTrace.Provider value={trace}><FormProvider {...form}>
      <FieldRenderer field={{
        name: 'contributors.0.choice', path: 'contributors.0.choice', type: 'select', dataType: 'string',
        required: false, localized: false, optionSource: { path: 'contributors.choice', dependsOn: ['category'] },
      }} disabled={false} modelId="articles" client={client as never} />
    </FormProvider></EditorRuleTrace.Provider></QueryClientProvider>
  }
  try {
    await act(async () => root.render(<Article />))
    await act(async () => element.querySelector<HTMLButtonElement>('[data-options]')!.click())
    expect([...responses.keys()]).toEqual(['A'])
    await act(async () => move())
    expect([...responses.keys()]).toEqual(['A', 'B'])
    await act(async () => responses.get('B')!([{ label: 'New choice', value: 'new' }]))
    await act(async () => responses.get('A')!([{ label: 'Old choice', value: 'old' }]))
    await vi.waitFor(() => expect(element.textContent).toContain('New choice'))
    expect(element.textContent).not.toContain('Old choice')
    expect(trace.snapshot().filter(item => item.kind === 'options').map(item => [item.rowIdentity, item.result]))
      .toEqual([[first.id, 'pending'], [second.id, 'pending'], [second.id, 'accepted'], [first.id, 'discarded:stale']])
    expect(JSON.stringify(trace.snapshot())).not.toContain('New choice')
  } finally {
    close()
    await act(async () => root.unmount())
    queries.clear()
  }
})
