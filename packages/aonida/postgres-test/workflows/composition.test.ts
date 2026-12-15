import { expect, test } from 'vite-plus/test'
import { defineModule, ModuleRegistry } from 'aonida'
import { resolveModules } from '../../dist/packages/aonida/src/models/registry.js'
import { actions, articles, products } from './catalog.js'
import type { Contribution } from './contracts.js'

// Strip the proposed key before passing modules to the current strict resolver.
// Stage 08 can accept it in Module itself and reuse the same ordered traversal.
function compose(input: readonly Contribution[]) {
  const declarations = new Map(input.map(module => [module.name, module.workflows]))
  const registry = new ModuleRegistry(resolveModules(input.map(({ workflows: _, ...module }) => module)))
  const workflows = new Map<string, NonNullable<Contribution['workflows']>[number]>()
  for (const module of registry.ordered) {
    for (const definition of declarations.get(module.name) ?? []) {
      if (workflows.has(definition.name)) throw new Error('duplicate active workflow')
      workflows.set(definition.name, definition)
    }
  }
  return { registry, resolve: (name: string) => workflows.get(name), names: [...workflows.keys()] }
}

test('workflow registrations follow native dependency order and stay local to one App', () => {
  const cms = { ...defineModule({ name: 'cms', operations: actions }), workflows: [articles] }
  const shop = { ...defineModule({ name: 'shop', modules: { required: ['cms'] } }), workflows: [products] }
  const full = compose([shop, cms])
  expect(full.names).toEqual(['articles.import', 'products.import'])
  expect(full.registry.getOperation('product.publish')?.name).toBe('product.publish')
  expect(full.resolve('products.import')).toBe(products)
  expect(compose([cms]).resolve('products.import')).toBeUndefined()
  expect(compose([defineModule({ name: 'simple' })]).names).toEqual([])
  expect(() => compose([shop])).toThrow(expect.objectContaining({ code: 'MISSING_DEPENDENCY' }))
  expect(() => compose([cms, { ...shop, workflows: [{ ...articles, version: 2 }] }])).toThrow('duplicate active workflow')
})
