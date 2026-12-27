import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Event, Operation } from '../application/instance.js'
import { ModuleRegistry, resolveModules } from './registry.js'

const operation = Operation.mutation({
  name: 'catalog.lookup',
  input: z.object({ id: z.string() }),
  access: { permission: 'documents:read' },
  run: ({ input }) => ({ id: input.id }),
})

describe('module composition', () => {
  test('resolves module-contributed operations by name after registration', () => {
    const registry = new ModuleRegistry(resolveModules([{ name: 'catalog', operations: [operation] }]))
    expect(registry.getOperation('catalog.lookup')).toMatchObject({ name: operation.name, access: operation.access })
    expect(registry.getOperation('catalog.missing')).toBeUndefined()
  })

  test('rejects duplicate operation names before application initialization', () => {
    const duplicate = Operation.mutation({ ...operation, name: 'catalog.lookup' })
    expect(() => new ModuleRegistry(resolveModules([
      { name: 'catalog', operations: [operation] },
      { name: 'search', operations: [duplicate] },
    ]))).toThrow(expect.objectContaining({ code: 'DUPLICATE_OPERATION', message: expect.stringContaining('catalog.lookup') }))
  })

  test('snapshots authorization rules for contributed operations', () => {
    const additionalPermissions: `${string}:${string}`[] = ['media:read']
    const mutable = {
      kind: 'mutation' as const,
      name: 'catalog.mutable', input: z.object({}), access: { permission: 'documents:read' as const, additionalPermissions },
      run: () => null,
    }
    const registry = new ModuleRegistry(resolveModules([{ name: 'catalog', operations: [mutable] }]))
    additionalPermissions.push('documents:delete')
    expect(registry.getOperation(mutable)).toBe(registry.getOperation('catalog.mutable'))
    expect(registry.getOperation({ ...mutable })).toBeUndefined()
    expect(registry.getOperation('catalog.mutable')?.access.additionalPermissions).toEqual(['media:read'])
  })

  test('rejects malformed module identities and duplicate dependencies as configuration errors', () => {
    expect(() => resolveModules([null as never])).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    expect(() => resolveModules([{ name: ' catalog ' }])).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    expect(() => resolveModules([{ name: 'catalog', modules: { required: [' shared '] } }])).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
    expect(() => resolveModules([{ name: 'catalog', modules: { required: ['shared', 'shared'] } }])).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
  })

  test('retains explicit missing-dependency and cycle failures', () => {
    expect(() => resolveModules([{ name: 'catalog', modules: { required: ['missing'] } }])).toThrow(expect.objectContaining({ code: 'MISSING_DEPENDENCY' }))
    expect(() => resolveModules([
      { name: 'catalog', modules: { required: ['search'] } },
      { name: 'search', modules: { required: ['catalog'] } },
    ])).toThrow(expect.objectContaining({ code: 'MODULE_CYCLE' }))
  })
})

test('resolves optional edges only at runtime, including mixed cycles', () => {
  const feature = { name: 'feature', modules: { optional: ['missing', 'base'] } }
  expect(resolveModules([feature, { name: 'base' }]).map(module => module.name)).toEqual(['feature', 'base'])
  expect(resolveModules([feature, { name: 'base', modules: { required: ['feature'] } }]).map(m => m.name)).toEqual(['feature', 'base'])
  expect(() => resolveModules([{ ...feature, modules: { ...feature.modules, required: ['base'] } }])).toThrowError(expect.objectContaining({ code: 'INVALID_CONFIG' }))
})

test('rejects duplicate event ownership and obsolete module options', () => {
  const event = Event({ name: 'catalog.productCreated', schema: z.object({ id: z.string() }) })
  expect(() => new ModuleRegistry([{ name: 'catalog', events: [event] }, { name: 'search', events: [event] }])).toThrow(/duplicate event/)
  expect(() => resolveModules([{ name: 'catalog', subscriptions: {} } as never])).toThrowError(expect.objectContaining({ code: 'INVALID_CONFIG' }))
  expect(() => resolveModules([{ name: 'catalog', requires: [] } as never])).toThrow(/modules.required/)
  expect(() => resolveModules([{ name: 'catalog', modules: { required: ['content'], optional: ['content'] } }])).toThrow(/unique/)
})

import { Module } from './types.js'

test('API keys compile once into the registry without leaking implementations', () => {
  const availability = Operation.query({
    input: z.string(), output: z.boolean(), access: { permission: 'documents:read' },
    run: ({ input }) => input !== 'private-value',
  })
  const inventory = Module({ name: 'inventory', services: { availability, helper: () => 1 } })
  const registry = new ModuleRegistry(resolveModules([inventory]))
  expect(registry.describeOperations()).toEqual([{
    name: 'inventory.availability', owner: 'inventory', kind: 'query',
    permission: 'documents:read', additionalPermissions: [], humanOnly: false, management: false,
    idempotent: false, rateLimited: false, outputValidated: true,
  }])
  expect(registry.management.size).toBe(0)
  expect(registry.getOperation('inventory.helper')).toBeUndefined()
  expect(registry.getOperation(availability)).toBeUndefined()
  expect(new ModuleRegistry(resolveModules([inventory({ enabled: false })])).describeOperations()).toEqual([])
  expect(() => Module({ name: 'inventory', services: { availability, duplicate: availability } })).toThrow()
  expect(() => Module({ name: 'inventory', services: { lookup: operation } })).toThrow()
  expect(() => Module({ name: 'catalog', operations: [operation], services: { lookup: () => 1 } })).toThrow()
  expect(() => Operation.query({ ...availability, idempotent: true })).toThrow(/mutations/)
})
