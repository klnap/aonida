import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import {
  Model,
  array,
  primitiveList,
  number,
  group,
  computed,
  generated,
  reference,
} from '../src/models/declarations.js'
import { fieldPermissionId } from '../../modules/auth/permissions.js'

const field = (path) => ({ op: 'field', path })
const double = (path) => ({
  resultType: 'number',
  expression: { op: 'add', left: field(path), right: field(path) },
})
const rates = Model({
  name: 'rates',
  localization: 'none',
  schema: {
    detail: group({ required: false, fields: { amount: number({ required: false }) } }),
    annual: computed(double('detail.amount')),
    total: generated(double('annual')),
  },
})
const lookup = (path) =>
  computed({ resultType: 'number', expression: { op: 'lookup', relation: 'rate', field: path } })
const sum = (path) =>
  computed({
    resultType: 'number',
    expression: { op: 'aggregate', relation: 'rates', operation: 'sum', field: path },
  })
const quotes = Model({
  name: 'quotes',
  localization: 'none',
  schema: {
    rate: reference('rates', { required: false }),
    rates: reference('rates', { required: false, many: true }),
    virtual: lookup('annual'),
    materialized: lookup('total'),
    combined: sum('total'),
    count: computed({
      resultType: 'number',
      expression: { op: 'aggregate', relation: 'rates', operation: 'count' },
    }),
  },
})
test(
  'computed lookups and sums require every ancestor and transitive input of a stored calculation',
  () =>
    customScenario([rates, quotes], async ({ services: { api } }) => {
      const create = (amount) => api.create({ model: 'rates', data: { detail: { amount } } })
      const one = await create(3)
      const two = await create(7)
      const { id } = await api.create({
        model: 'quotes',
        data: { rate: one.id, rates: [one.id, two.id] },
      })
      const grants = [
        'model.rates:read',
        'model.quotes:read',
        ...['rate', 'rates', 'virtual', 'materialized', 'combined', 'count'].map((key) =>
          fieldPermissionId('quotes', key, 'read'),
        ),
        ...['detail', 'detail.amount', 'annual', 'total'].map((key) =>
          fieldPermissionId('rates', key, 'read'),
        ),
      ]
      const read = (omit, models = '*') =>
        api.findById({
          model: 'quotes',
          id,
          context: {
            actor: { type: 'user', id: 'reviewer' },
            authorization: {
              superAdmin: false,
              roles: [],
              models,
              permissions: grants.filter((g) => g !== omit),
            },
          },
        })
      const full = { virtual: 6, materialized: 12, combined: 40, count: 2 }
      expect(await read()).toMatchObject(full)
      for (const path of ['detail', 'detail.amount', 'annual']) {
        expect(await read(fieldPermissionId('rates', path, 'read')), path).toMatchObject({
          virtual: null,
          materialized: null,
          combined: null,
          count: 2,
        })
      }
      expect(await read(fieldPermissionId('rates', 'total', 'read'))).toMatchObject({
        virtual: 6,
        materialized: null,
        combined: null,
        count: 2,
      })
      expect(await read(fieldPermissionId('quotes', 'rate', 'read'))).toMatchObject({
        ...full,
        virtual: null,
        materialized: null,
      })
      expect(await read(fieldPermissionId('quotes', 'rates', 'read'))).toMatchObject({
        ...full,
        combined: null,
        count: 0,
      })
      for (const result of [await read('model.rates:read'), await read(undefined, ['quotes'])])
        expect(result).toMatchObject({
          virtual: null,
          materialized: null,
          combined: null,
          count: 0,
        })
      expect(await read()).toMatchObject(full)
    }),
  60000,
)

test('a lookup of a line-item total requires both the collection and its numeric input', () => {
  const invoices = Model({
    name: 'invoices',
    localization: 'none',
    schema: {
      lines: array({ required: false, fields: { amount: number({ required: false }) } }),
      total: computed({
        resultType: 'number',
        expression: { op: 'aggregate', relation: 'lines', field: 'amount', operation: 'sum' },
      }),
    },
  })
  const orders = Model({
    name: 'orders',
    localization: 'none',
    schema: {
      invoice: reference('invoices', { required: false }),
      charge: computed({
        resultType: 'number',
        expression: { op: 'lookup', relation: 'invoice', field: 'total' },
      }),
    },
  })
  return customScenario([invoices, orders], async ({ services: { api } }) => {
    const invoice = await api.create({
      model: 'invoices',
      data: { lines: [{ amount: 2 }, { amount: 5 }] },
    })
    expect(invoice.total).toBe(7)
    const { id, charge } = await api.create({ model: 'orders', data: { invoice: invoice.id } })
    expect(charge).toBe(7)
    const read = async (omit) => {
      const permissions = [
        'model.orders:read',
        'model.invoices:read',
        'field.orders.invoice:read',
        'field.orders.charge:read',
        ...['total', 'lines', 'lines.amount']
          .filter((path) => path !== omit)
          .map((path) => fieldPermissionId('invoices', path, 'read')),
      ]
      return (
        await api.findById({
          model: 'orders',
          id,
          context: {
            actor: { type: 'user', id: 'reviewer' },
            authorization: { superAdmin: false, roles: [], permissions },
          },
        })
      ).charge
    }
    for (const path of ['lines', 'lines.amount', 'total']) expect(await read(path)).toBeNull()
    expect(await read()).toBe(7)
  })
}, 60000)

test('list totals and item counts use independent grants without requiring unrelated row fields', () => {
  const batches = Model({
    name: 'batches',
    localization: 'none',
    schema: {
      weights: primitiveList({ required: false, itemType: 'number' }),
      items: array({ required: false, fields: { cost: number({ required: false }) } }),
      weight: computed({
        resultType: 'number',
        expression: { op: 'aggregate', relation: 'weights', operation: 'sum' },
      }),
      size: computed({
        resultType: 'number',
        expression: { op: 'aggregate', relation: 'items', operation: 'count' },
      }),
    },
  })
  const shipment = Model({
    name: 'shipments',
    localization: 'none',
    schema: {
      batch: reference('batches', { required: false }),
      weight: computed({
        resultType: 'number',
        expression: { op: 'lookup', relation: 'batch', field: 'weight' },
      }),
      size: computed({
        resultType: 'number',
        expression: { op: 'lookup', relation: 'batch', field: 'size' },
      }),
    },
  })
  return customScenario([batches, shipment], async ({ services: { api } }) => {
    const batch = await api.create({
      model: 'batches',
      data: { weights: [1, 3, 5], items: [{ cost: 30 }, { cost: 50 }] },
    })
    const { id } = await api.create({ model: 'shipments', data: { batch: batch.id } })
    for (const [paths, weight, size] of [
      [[], null, null],
      [['weights'], 9, null],
      [['items'], null, 2],
      [['items', 'weights'], 9, 2],
    ]) {
      const permissions = [
        'model.batches:read',
        'model.shipments:read',
        ...['batch', 'weight', 'size'].map((path) => fieldPermissionId('shipments', path, 'read')),
        ...['weight', 'size', ...paths].map((path) => fieldPermissionId('batches', path, 'read')),
      ]
      const context = {
        actor: { type: 'user', id: 'reviewer' },
        authorization: { superAdmin: false, roles: [], permissions },
      }
      expect(await api.findById({ model: 'shipments', id, context })).toMatchObject({
        weight,
        size,
      })
    }
  })
}, 60000)

test('reading an aggregate through a second relationship still checks the final model and source field', () => {
  const through = (field) =>
    computed({ resultType: 'number', expression: { op: 'lookup', relation: 'quote', field } })
  const orders = Model({
    name: 'orders',
    localization: 'none',
    schema: {
      quote: reference('quotes', { required: false }),
      amount: through('combined'),
      units: through('count'),
      first: through('virtual'),
    },
  })
  return customScenario([rates, quotes, orders], async ({ services: { api } }) => {
    const rate = await api.create({ model: 'rates', data: { detail: { amount: 4 } } })
    const quote = await api.create({ model: 'quotes', data: { rate: rate.id, rates: [rate.id] } })
    const { id } = await api.create({ model: 'orders', data: { quote: quote.id } })
    const grants = [
      'model.orders:read',
      'model.quotes:read',
      'model.rates:read',
      ...['quote', 'amount', 'units', 'first'].map((path) =>
        fieldPermissionId('orders', path, 'read'),
      ),
      ...['combined', 'count', 'virtual', 'rate', 'rates'].map((path) =>
        fieldPermissionId('quotes', path, 'read'),
      ),
      ...['total', 'annual', 'detail', 'detail.amount'].map((path) =>
        fieldPermissionId('rates', path, 'read'),
      ),
    ]
    for (const [omit, amount, units, first] of [
      [undefined, 16, 1, 8],
      ['model.rates:read', null, null, null],
      ['field.rates.total:read', null, 1, 8],
      ['field.quotes.rates:read', null, null, 8],
      ['field.quotes.rate:read', 16, 1, null],
    ]) {
      const context = {
        actor: { type: 'user', id: 'reviewer' },
        authorization: {
          superAdmin: false,
          roles: [],
          permissions: grants.filter((g) => g !== omit),
        },
      }
      expect(await api.findById({ model: 'orders', id, context }), omit).toMatchObject({
        amount,
        units,
        first,
      })
    }
  })
}, 60000)
