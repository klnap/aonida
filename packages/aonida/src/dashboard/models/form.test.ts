import { expect, test, vi } from 'vite-plus/test'
import { bindMutation } from '../api/facades.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { applyOperationValidationIssues, operationSchema } from './form.js'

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
