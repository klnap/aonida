import { test, expect } from 'vite-plus/test'
import { z } from 'zod'
import { ModuleRegistry, resolveModules } from '../models/registry.js'
import { defineModule } from '../models/types.js'
import { defineWorkflow, defineStep } from '../../../modules/workflows/contracts.js'

test('workflow registration is validated, ordered, unique and instance local', () => {
  const definition = defineWorkflow({ name: 'posts.import', version: 1, input: z.string(),
    access: { permission: 'documents:read' }, async run({ input }) { return input } })
  const feature = defineModule({ name: 'posts', workflows: [definition] })
  expect(new ModuleRegistry(resolveModules([feature])).getWorkflow(definition.name)).toBe(definition)
  expect(new ModuleRegistry([]).getWorkflow(definition.name)).toBeUndefined()
  expect(() => new ModuleRegistry([feature, { ...feature, name: 'second' }])).toThrow()
  expect(() => defineWorkflow({ ...definition, version: 0 })).toThrow()
  expect(() => defineStep({ name: 'bad', mode: 'external', input: z.string(), output: z.string(),
    async run({ input }) { return input } })).toThrow()
})
