import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Module } from '../models/types.js'
import { Model, text, relationship, array, blocks } from '../models/declarations.js'
import { resolveModules } from '../models/registry.js'
import { createModuleLifecycle } from './module-lifecycle.js'
import { compileAppSchema } from './app-services.js'
import { Operation, type App } from './instance.js'
import { PermissionRegistry } from '../../../modules/auth/index.js'

const asset = Model({ name: 'asset', schema: { title: text() } })
const catalog = Module({ name: 'catalog', models: [asset], permissions: { approve: { en: 'Approve', pl: 'Zatwierdź' } } })
const bridge = Module({ name: 'bridge', modules: { required: ['catalog'] } })

test('declarations snapshot public methods and labels without executing them', async () => {
  const api = { approve: (id: string) => id }
  const permissions = { approve: { en: 'Approve' } }
  const loans = Module({ name: 'loans', services: api, permissions })
  permissions.approve.en = 'Changed'
  api.approve = () => 'Changed'
  const list = resolveModules([loans])
  const runtime = createModuleLifecycle()
  await runtime.initialize(list, {} as App, new AbortController().signal)
  try {
    expect((runtime.resolver.get('loans') as typeof api).approve('x')).toBe('x')
    expect(new PermissionRegistry(list).get('loans:approve')?.label).toEqual({ en: 'Approve' })
    expect(new PermissionRegistry(resolveModules([loans({ enabled: false })])).has('loans:approve')).toBe(false)
  } finally { await runtime.close() }
})

test.each(['then','apply','call','bind','prototype','constructor','length','caller','__proto__'])('rejects unsafe method %s', key => {
  expect(() => Module({ name: 'unsafe', services: { [key]: () => null } })).toThrow()
})

test('does not execute getters or accept role or former permission declarations', () => {
  let accessed = false
  expect(() => Module({ name: 'unsafe', services: { get value() { accessed = true; return () => 1 } } })).toThrow()
  expect(accessed).toBe(false)
  for (const extra of [{ roles: {} }, { permissions: [] }, { homepage: 'x' }])
    expect(() => resolveModules([Module({ name: 'unsafe', ...extra } as never)])).toThrow()
})

test('relationships in nested arrays, inline blocks and polymorphic references need direct required edges', () => {
  for (const field of [
    relationship({ model: 'asset' }), array({ schema: { related: relationship({ model: 'asset' }) } }),
    blocks({ blocks: [{ id: 'card', fields: { related: relationship({ model: 'asset' }) } }] }),
    relationship({ model: ['asset','loan'] }),
  ]) {
    const loan = Model({ name: 'loan', schema: { link: field } })
    const feature = Module({ name: 'loans', modules: { required: ['bridge'], optional: ['catalog'] }, models: [loan] })
    expect(() => compileAppSchema({ models: [],modules: [feature, catalog, bridge] })).toThrow(/must require "catalog"/)
  }
  const loan = Model({ name: 'loan', schema: { link: relationship({ model: 'asset' }) } })
  expect(compileAppSchema({ models: [],modules: [catalog, Module({ name:'loans', models:[loan], modules:{required:['catalog']} })] }).models).toHaveLength(2)
})

test('references never mint permissions and optional or transitive grants are insufficient', () => {
  const operation = Operation.mutation({ name: 'loans.run', input: z.string(), access: { permission: 'catalog:approve' }, run: () => true })
  const feature = Module({ name: 'loans', operations:[operation],modules:{required:['bridge']} })
  expect(() => compileAppSchema({ models: [], modules: [catalog,bridge,feature] })).toThrow(/must require "catalog"/)
  expect(() => compileAppSchema({ models: [], modules: [{name:'loans',operations:[operation]}] })).toThrow(/unregistered/)
  expect(() => compileAppSchema({ models: [], modules: [catalog, {name:'loans', modules:{required:['catalog']}, operations:[operation]}] })).not.toThrow()
})

test('capturing a dependency method cannot grant a transitive caller access', async () => {
  const runtime = createModuleLifecycle()
  const provider = Module({ name: 'supplier', services: { list: () => ['item'] } })
  let captured!: () => string[]
  const relay = Module({ name: 'relay', modules: { required: ['supplier'] },
    services: { list: () => captured() } })
  const consumer = Module({ name: 'consumer', modules: { required: ['relay'] },
    services: { leak: () => captured() } })
  await runtime.initialize(resolveModules([provider, relay, consumer]), {} as App, new AbortController().signal)
  try {
    captured = (runtime.resolver.get('supplier') as { list(): string[] }).list
    expect((runtime.resolver.get('relay') as { list(): string[] }).list()).toEqual(['item'])
    expect(() => (runtime.resolver.get('consumer') as { leak(): string[] }).leak()).toThrow(/must declare/)
    expect(captured()).toEqual(['item'])
  } finally { await runtime.close() }
})

test.each(['model.asset:read', 'field.asset.title:read'])('generated permission %s also requires its model owner', permission => {
  const operation = Operation.mutation({ name: 'review.check', input: z.string(), access: { permission }, run: () => true })
  const review = Module({ name: 'review', operations: [operation] })
  expect(() => compileAppSchema({ models: [], modules: [catalog, review] })).toThrow(/must require "catalog"/)
})
