import { expect, test } from 'vite-plus/test'
import { inspectOperations } from './cli-discovery.js'
import type { Module } from '../models/types.js'

const schema = { toJSONSchema: () => ({ type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }) }
const operation = (name: string, input: unknown = schema, output: unknown = schema) => ({
  name, kind: 'query', input, output, access: { permission: 'documents:read' }, run: () => null,
})
const inspect = (modules: unknown[], query: { module?: string; operation?: string }) =>
  inspectOperations(modules as Module[], query)

test('focused module and operation inspections report owners, dependencies and unknown states', () => {
  const modules = [
    { name: 'review', modules: { required: ['identity'], optional: ['search'] }, operations: [operation('review.lookup')] },
    { name: 'search', operations: [operation('review.lookup')] },
    { name: 'disabled', enabled: false, operations: [operation('disabled.lookup')] },
  ]
  expect(inspect(modules, { operation: 'review.lookup' })).toMatchObject({ status: 'ambiguous', complete: true, candidates: [
    { module: 'review', operation: 'review.lookup' }, { module: 'search', operation: 'review.lookup' },
  ] })
  expect(inspect(modules, { module: 'review', operation: 'review.lookup' })).toMatchObject({
    status: 'incomplete', complete: true, operations: [{ module: 'review', status: 'incomplete', dependencies: {
      required: ['identity'], optional: ['search'], missing: ['identity'], activeOptional: ['search'],
    } }],
  })
  expect(inspect(modules, { module: 'disabled' })).toMatchObject({ status: 'disabled', operations: [] })
  expect(inspect(modules, { operation: 'absent' })).toMatchObject({ status: 'unknown', operations: [] })
  expect(inspect(modules, { module: 'absent' })).toMatchObject({ status: 'unknown', operations: [] })
})

test('operation inspections identify opaque shapes and never return a truncated operation set as complete', () => {
  const modules = [
    { name: 'opaque', operations: [operation('opaque.inspect', {}, null)] },
    { name: 'large', operations: Array.from({ length: 33 }, (_, index) => operation(`large.operation${index}`)) },
  ]
  expect(inspect(modules, { module: 'opaque' })).toMatchObject({ status: 'registered', complete: true, operations: [{ output: { type: 'opaque' } }] })
  expect(inspect(modules, { operation: 'opaque.inspect', module: 'opaque' })).toMatchObject({ status: 'opaque', complete: true })
  expect(inspect(modules, { module: 'large' })).toMatchObject({ status: 'incomplete', complete: false, total: 33, operations: [] })
})
