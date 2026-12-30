// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import { bindMutation } from '../api/facades.js'
import type { DashboardClient } from '../api/client.js'
import { DashboardClientContext } from '../api/dashboard-queries.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { applyOperationValidationIssues, Form, operationSchema } from './form.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.mock('../components/dashboard-prompt.js', () => ({ useDashboardPrompt: () => async () => false }))
vi.mock('../components/dashboard-toast.js', () => ({ useDashboardToast: () => ({ error() {}, info() {}, success() {} }) }))
vi.mock('../extensions/dashboard-views.js', () => ({ useRichTextFeatures: () => undefined, useRichTextFeatureLoader: () => async () => undefined }))
vi.mock('../extensions/model-contributions.js', () => ({
  useModelContributions: () => ({ commentAnchorKey: () => 'reference' }),
  useOptionalModelContributions: () => undefined,
}))

test('operation validation issues from both contracts map only to declared paths', () => {
  const operation = bindMutation({ name: 'orders.dispatch', idempotent: true, fields: [
    { name: 'packages', type: 'number', required: true },
    { name: 'carrier', type: 'object', required: true, fields: [
      { name: 'reference', type: 'string', required: true },
    ] },
  ] })
  const model = operationSchema(operation)

  const setError = vi.fn()
  const error = new DashboardRequestError(400, 'VALIDATION_FAILED', 'Operation input is invalid', [
    { documentId: '', field: 'packages', scope: 'shared', code: 'INVALID_FIELD', message: 'Package count is invalid' },
    { documentId: '', field: 'carrier.unknown', scope: 'shared', code: 'INVALID_FIELD', message: 'Unknown legacy field' },
  ],
    undefined, undefined, undefined, undefined, [
      { path: 'carrier.reference', code: 'invalid', message: 'Reference is invalid' },
      { path: 'carrier.missing', code: 'unknownField', message: 'Unknown nested field' },
      { path: 'missing', code: 'unknownField', message: 'Unknown field' },
    ])

  applyOperationValidationIssues(model.fields, error, setError)
  expect(setError.mock.calls).toEqual([
    ['packages', { type: 'INVALID_FIELD', message: 'Package count is invalid' }],
    ['carrier.reference', { type: 'invalid', message: 'Reference is invalid' }],
  ])
})

test('operation validation failures retain submitted field values', async () => {
  let rejectRequest!: (error: unknown) => void
  const request = new Promise((_, reject) => { rejectRequest = reject })
  const execute = vi.fn(() => request)
  const client = { execute } as unknown as DashboardClient
  const { use: _use, ...operation } = bindMutation({ name: 'orders.dispatch', idempotent: true, fields: [
    { name: 'reference', type: 'string', required: true },
  ] })
  const error = new DashboardRequestError(400, 'VALIDATION_FAILED', 'Operation input is invalid', [],
    undefined, undefined, undefined, undefined, [
      { path: 'reference', code: 'invalid', message: 'Reference is invalid' },
    ])
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const host = document.createElement('div')
  const root = createRoot(host)

  try {
    await act(async () => root.render(h(QueryClientProvider, { client: queryClient },
      h(DashboardClientContext.Provider, { value: client },
        h(Form, { operation, defaultValues: { reference: 'TRACK-123' } })))))
    const form = host.querySelector('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(execute).toHaveBeenCalledTimes(1)

    await act(async () => {
      rejectRequest(error)
      await request.catch(() => undefined)
    })
    expect(host.querySelector('input')?.value).toBe('TRACK-123')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Reference is invalid')
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
  }
})

test.each([
  { defaults: { carrier: { routes: [] } }, missing: '["carrier.routes"]' },
  { defaults: { 'carrier.routes': [] }, missing: 'carrier.routes' },
])('distinguishes literal and nested required inputs: $missing', async ({ defaults, missing }) => {
  const { use: _use, ...operation } = bindMutation({
    name: 'orders.dispatch', idempotent: true, fields: [], unsupportedRequired: [
      { path: 'carrier.routes', optionalParents: [] },
      { path: '["carrier.routes"]', segments: ['carrier.routes'], optionalParents: [] },
    ],
  })
  const host = document.createElement('div')
  const root = createRoot(host)
  const queryClient = new QueryClient()
  try {
    await act(async () => root.render(h(QueryClientProvider, { client: queryClient },
      h(DashboardClientContext.Provider, { value: {} as DashboardClient },
        h(Form, { operation, defaultValues: defaults, composer: { main: [], aside: [] } })))))
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(host.querySelector('[role="alert"].col-span-full + * + aside')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(`${missing}:`)
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
  }
})

test('a generated form reports only unbound required inputs without a renderer', async () => {
  const { use: _use, ...operation } = bindMutation({
    name: 'orders.dispatch', idempotent: true, fields: [], unsupportedRequired: [
      { path: 'carrier.routes', optionalParents: [] },
      { path: 'customs.codes', optionalParents: ['customs'] },
      { path: 'parcel.tags', optionalParents: ['parcel'] },
      { path: 'items', optionalParents: [] },
    ],
  })
  const queryClient = new QueryClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(h(QueryClientProvider, { client: queryClient },
      h(DashboardClientContext.Provider, { value: {} as DashboardClient }, h(Form, { operation, defaultValues: { items: [], parcel: {} } })))))
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(2)
    expect(host.textContent).toContain('parcel.tags')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('carrier.routes')
    await act(async () => root.render(h(QueryClientProvider, { client: queryClient },
      h(DashboardClientContext.Provider, { value: {} as DashboardClient },
        h(Form, { operation, children: ({ renderDefault }) => renderDefault() })))))
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(2)
    expect(host.textContent).toContain('carrier.routes')
    expect(host.textContent).toContain('parcel.tags')
    await act(async () => root.render(h(QueryClientProvider, { client: queryClient },
      h(DashboardClientContext.Provider, { value: {} as DashboardClient },
        h(Form, { operation }, h('input', { name: 'carrier.routes' }))))))
    expect(host.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
  }
})

test.each([
  { defaults: {}, expected: {} },
  { defaults: { carrier: { address: { street: 'Main' } } }, expected: { carrier: { address: { street: 'Main' } } } },
])('duplicate submits preserve optional group defaults: $defaults', async ({ defaults, expected }) => {
  let finishRequest!: (value: unknown) => void
  const request = new Promise(resolve => { finishRequest = resolve })
  const execute = vi.fn(() => request)
  const client = { execute } as unknown as DashboardClient
  const { use: _use, ...operation } = bindMutation({ name: 'orders.dispatch', idempotent: true, fields: [
    { name: 'carrier', type: 'object', required: false, fields: [
      { name: 'address', type: 'object', required: true, fields: [
        { name: 'street', type: 'string', required: true },
      ] },
    ] },
  ] })
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const host = document.createElement('div')
  const root = createRoot(host)
  const form = h(Form, { operation, defaultValues: defaults })

  try {
    await act(async () => root.render(h(QueryClientProvider, { client: queryClient },
      h(DashboardClientContext.Provider, { value: client }, form))))
    const element = host.querySelector('form')!
    expect(element.querySelector('input')).not.toBeNull()
    await act(async () => {
      element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith('orders.dispatch', expected, expect.anything())

    await act(async () => { finishRequest({}); await request })
    expect(execute).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
  }
})
