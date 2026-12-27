import { expect, test } from 'vite-plus/test'
import {
  actorFieldPermissions,
  allSecretFieldPermissions,
  projectRoleDocument,
} from '../services/authorization/field-access.js'

const field = (path, type, options = {}) => ({
  path,
  name: path.split('.').at(-1),
  type,
  ...options,
})
const ref = (path) => ({ op: 'field', path })
const computed = (path, expression) => field(path, 'computed', { expression })
const customer = {
  id: 'customer',
  fields: [
    field('profile', 'group', { fields: [field('profile.name', 'text')] }),
    field('display', 'generated', {
      expression: {
        op: 'concat',
        values: [{ op: 'literal', valueType: 'string', value: 'Customer ' }, ref('profile.name')],
      },
    }),
  ],
}
const item = {
  id: 'item',
  fields: [
    field('cost', 'number'),
    field('quantity', 'number'),
    computed('total', { op: 'multiply', left: ref('cost'), right: ref('quantity') }),
  ],
}
const invoice = {
  id: 'invoice',
  fields: [
    field('buyer', 'relationship', { relationTo: 'customer' }),
    field('items', 'relationship', { relationTo: 'item', hasMany: true }),
    field('approved', 'checkbox'),
    field('fallback', 'text'),
    computed('label', {
      op: 'if',
      condition: ref('approved'),
      then: { op: 'lookup', relation: 'buyer', field: 'display' },
      else: ref('fallback'),
    }),
    computed('count', { op: 'aggregate', relation: 'items', operation: 'count' }),
    computed('amount', { op: 'aggregate', relation: 'items', operation: 'sum', field: 'total' }),
  ],
}
const schema = [invoice, customer, item]
function key(denied, models = '*') {
  const fields = schema.map(({ id, fields }) => ({
    model: id,
    fields: fields
      .flatMap((field) => [field, ...(field.fields ?? [])])
      .map(({ path }) => ({ path, read: id + '.' + path !== denied, write: false })),
  }))
  return {
    type: 'machine',
    kind: 'secret',
    access: { models, fields, permissions: ['documents:read'] },
  }
}
function derived(actor, models = schema) {
  const direct = actorFieldPermissions(actor, 'invoice', models[0], models)
  const combined = allSecretFieldPermissions(models, actor)
  const results = (permissions) =>
    ['label', 'count', 'amount'].filter((name) =>
      permissions.includes('field.invoice.' + name + ':read'),
    )
  expect(results(combined)).toEqual(results(direct))
  return results(direct)
}

test('lookup requires the relation, both conditional arms and every generated source ancestor', () => {
  expect(derived(key())).toEqual(['label', 'count', 'amount'])
  for (const denied of [
    'invoice.buyer',
    'invoice.approved',
    'invoice.fallback',
    'invoice.label',
    'customer.display',
    'customer.profile',
    'customer.profile.name',
  ]) {
    expect(derived(key(denied)), denied).toEqual(['count', 'amount'])
  }
  expect(derived(key(undefined, ['invoice', 'item']))).toEqual(['count', 'amount'])
})

test('count needs the target scope but does not depend on fields used only by the sum', () => {
  for (const denied of ['item.cost', 'item.quantity', 'item.total', 'invoice.amount']) {
    expect(derived(key(denied)), denied).toEqual(['label', 'count'])
  }
  expect(derived(key('invoice.count'))).toEqual(['label', 'amount'])
  expect(derived(key('invoice.items'))).toEqual(['label'])
  expect(derived(key(undefined, ['invoice', 'customer']))).toEqual(['label'])
  expect(derived(key(undefined, ['invoice', 'customer', 'item']))).toEqual([
    'label',
    'count',
    'amount',
  ])
})

test('missing schema targets, dependencies and expressions fail closed for affected results only', () => {
  expect(derived(key(), [invoice, item])).toEqual(['count', 'amount'])
  expect(derived(key(), [invoice, customer])).toEqual(['label'])
  for (const expression of [undefined, ref('profile.missing'), ref('missing')]) {
    const changed = {
      ...customer,
      fields: [customer.fields[0], field('display', 'generated', { expression })],
    }
    expect(derived(key(), [invoice, changed, item])).toEqual(['count', 'amount'])
  }
  for (const change of [
    { relation: undefined },
    { field: undefined },
    { relation: 'fallback' },
    { relation: 'missing' },
    { field: 'unknown' },
  ]) {
    const changed = {
      ...invoice,
      fields: invoice.fields.map((value) =>
        value.name === 'label'
          ? computed('label', { op: 'lookup', relation: 'buyer', field: 'display', ...change })
          : value,
      ),
    }
    expect(derived(key(), [changed, customer, item])).toEqual(['count', 'amount'])
  }
})

test('revoking a target dependency removes the derived value from projected documents', () => {
  const document = { id: 'i', label: 'Customer Ada', count: 2, amount: 42 }
  const project = (actor) =>
    projectRoleDocument(
      'invoice',
      document,
      invoice.fields,
      actorFieldPermissions(actor, 'invoice', invoice, schema),
    )
  expect(project(key())).toEqual(document)
  expect(project(key('customer.profile.name'))).toEqual({ id: 'i', count: 2, amount: 42 })
  expect(project(key('item.cost'))).toEqual({ id: 'i', label: 'Customer Ada', count: 2 })
  expect(project(key(undefined, ['invoice']))).toEqual({ id: 'i' })
})

test('a media reference with a target model cannot substitute for a lookup relationship', () => {
  const changed = {
    ...invoice,
    fields: invoice.fields.map((value) =>
      value.name === 'buyer' ? { ...value, type: 'assetUsage' } : value,
    ),
  }
  expect(derived(key(), [changed, customer, item])).toEqual(['count', 'amount'])
})
