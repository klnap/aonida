import { expect, test } from 'vite-plus/test'
import { bindMutation } from '../api/facades.js'
import { mergeOperationInput, operationSchema, resolveOperationBindings } from './form.js'

test('bound values hide matching fields and override editable values without changing caller data', () => {
  type Input = { orderId: string; revision: number; note: string; shipment?: { note?: string } }
  const { use: _use, ...operation } = bindMutation<Input, unknown>({ name: 'orders.ship', idempotent: true, fields: [
    { name: 'orderId', type: 'string', required: true },
    { name: 'revision', type: 'number', required: true },
    { name: 'note', type: 'string', required: true },
    { name: 'shipment', type: 'object', required: false, fields: [
      { name: 'note', type: 'string', required: false },
    ] },
  ] })
  const shipment = { note: '' }
  const resolved = resolveOperationBindings<Input>(operationSchema(operation), {
    orderId: 'order-17', revision: 8, shipment,
  }, operation.unsupportedRequired)

  expect(resolved.fields.map(field => field.name)).toEqual(['note'])
  expect(mergeOperationInput({ orderId: 'wrong', revision: 1, note: 'Checked' }, resolved.bindings)).toEqual({
    orderId: 'order-17', revision: 8, note: 'Checked', shipment: { note: '' },
  })
  expect(shipment).toEqual({ note: '' })
})

test('undefined and partial nested bindings leave unsupported required inputs visible to the caller', () => {
  type Input = { custom?: string; dispatch?: { route?: string } }
  const { use: _use, ...operation } = bindMutation<Input, unknown>({ name: 'orders.dispatch', idempotent: true, fields: [], unsupportedRequired: [
    { path: 'custom', segments: ['custom'], optionalParents: [] },
    { path: 'dispatch.route', segments: ['dispatch', 'route'], optionalParents: [] },
  ] })
  const model = operationSchema(operation)
  const missing = resolveOperationBindings<Input>(model, { custom: undefined, dispatch: {} }, operation.unsupportedRequired)
  const provided = resolveOperationBindings<Input>(model, { custom: 'provided', dispatch: { route: 'north' } }, operation.unsupportedRequired)

  expect(missing.bindings).toEqual({ dispatch: {} })
  expect(missing.unsupportedRequired?.map(input => input.path)).toEqual(['custom', 'dispatch.route'])
  expect(provided.unsupportedRequired).toEqual([])
})
