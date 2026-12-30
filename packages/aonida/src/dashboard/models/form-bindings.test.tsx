// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import { bindMutation } from '../api/facades.js'
import type { DashboardClient } from '../api/client.js'
import { DashboardClientContext } from '../api/dashboard-queries.js'
import { Form } from './form.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.mock('../components/dashboard-prompt.js', () => ({ useDashboardPrompt: () => async () => false }))
vi.mock('../components/dashboard-toast.js', () => ({ useDashboardToast: () => ({ error() {}, info() {}, success() {} }) }))
vi.mock('../extensions/dashboard-views.js', () => ({ useRichTextFeatures: () => undefined, useRichTextFeatureLoader: () => async () => undefined }))
vi.mock('../extensions/model-contributions.js', () => ({
  useModelContributions: () => ({ commentAnchorKey: () => 'reference' }),
  useOptionalModelContributions: () => undefined,
}))

test('typed bindings hide context fields, preserve caller objects, and merge into mutation input', async () => {
  type Input = { orderId: string; revision: number; note: string; shipment?: { note?: string } }
  type Output = { activityId: string }
  const execute = vi.fn().mockResolvedValue({ activityId: 'activity-1' })
  const client = { execute } as unknown as DashboardClient
  const { use: _use, ...operation } = bindMutation<Input, Output>({ name: 'orders.ship', idempotent: true, fields: [
    { name: 'orderId', type: 'string', required: true },
    { name: 'revision', type: 'number', required: true },
    { name: 'note', type: 'string', required: true },
    { name: 'shipment', type: 'object', required: false, fields: [
      { name: 'note', type: 'string', required: false },
    ] },
  ] })
  const shipment = { note: '' }
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const host = document.createElement('div')
  const root = createRoot(host)

  try {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <DashboardClientContext.Provider value={client}>
          <Form operation={operation} defaultValues={{ orderId: 'wrong', revision: 1, note: 'Checked', shipment: { note: 'wrong' } }}
            bindings={{ orderId: 'order-17', revision: 8, shipment }} />
        </DashboardClientContext.Provider>
      </QueryClientProvider>,
    ))
    expect(host.querySelector('#field-orderId')).toBeNull()
    expect(host.querySelector('#field-revision')).toBeNull()
    expect(host.querySelector('#field-shipment')).toBeNull()
    expect(host.querySelector('#field-note')).not.toBeNull()

    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(execute).toHaveBeenCalledWith('orders.ship', {
      orderId: 'order-17', revision: 8, note: 'Checked', shipment: { note: '' },
    }, expect.anything())
    expect(shipment).toEqual({ note: '' })
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
  }
})

test('undefined and partial nested bindings do not hide unsupported required inputs', async () => {
  type Input = { custom?: string; dispatch?: { route?: string } }
  const { use: _use, ...operation } = bindMutation<Input, unknown>({ name: 'orders.dispatch', idempotent: true, fields: [], unsupportedRequired: [
    { path: 'custom', segments: ['custom'], optionalParents: [] },
    { path: 'dispatch.route', segments: ['dispatch', 'route'], optionalParents: [] },
  ] })
  const queryClient = new QueryClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <DashboardClientContext.Provider value={{} as DashboardClient}>
          <Form operation={operation} bindings={{ custom: undefined, dispatch: {} }} />
        </DashboardClientContext.Provider>
      </QueryClientProvider>,
    ))
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(2)

    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <DashboardClientContext.Provider value={{} as DashboardClient}>
          <Form operation={operation} bindings={{ custom: 'provided', dispatch: { route: 'north' } }} />
        </DashboardClientContext.Provider>
      </QueryClientProvider>,
    ))
    expect(host.querySelector('[role="alert"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    queryClient.clear()
  }
})
