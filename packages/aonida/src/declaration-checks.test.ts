import { Operation } from './application/instance.js'
import { Module } from './models/types.js'
import { z } from 'zod'
import { expect, test } from 'vite-plus/test'
import { suggestion } from './declaration-checks.js'
import { Config } from './application/config.js'
import { diagnosticFromError } from './execution/health.js'
import { Model, reference, text } from './models/declarations.js'

test('offers one close registered name without resolving ambiguities or correcting input', () => {
  expect(suggestion('cateogry', ['category', 'tag'])).toBe('category')
  expect(suggestion('post', ['posts', 'cost'])).toBeUndefined()
  expect(suggestion('moduels', ['models', 'modules'])).toBeUndefined()
  expect(suggestion('unrelated', ['category'])).toBeUndefined()
})

test('only local inspection receives registry hints', () => {
  const database = { url: 'postgres://localhost/example' }
  const category = Model({ name: 'category', schema: { title: text({ required: false }) } })
  const product = Model({ name: 'product', schema: { category: reference('cateogry', { required: false }) } })
  const cases = [
    [{ database, moduless: ['private'] }, 'modules'],
    [{ database, authentication: { requireEmailCdoe: true } }, 'requireEmailCode'],
    [{ database, models: [category, product] }, 'category'],
    [{ database, modules: [{ name: 'catalog' }, { name: 'shop', modules: { required: ['catlaog'] } }] }, 'catalog'],
  ] as const
  for (const [input, expected] of cases) {
    let thrown: unknown
    try { Config(input as never) } catch (cause) { thrown = cause }
    expect(diagnosticFromError(thrown, '/project')).toMatchObject({ suggestion: expected })
    expect(diagnosticFromError(thrown).suggestion).toBeUndefined()
    expect(JSON.stringify(thrown)).not.toMatch(/private|suggestion/)
  }
})

test('only local diagnostics locate unregistered operation permissions', () => {
  for (const key of ['permission', 'additionalPermissions'] as const) {
    const access = key === 'permission' ? { permission: 'documents:wrtie' } as const
      : { permission: 'documents:read', additionalPermissions: ['documents:wrtie'] } as const
    const reserve = Operation.mutation({ input: z.object({}), access, run: () => undefined })
    let thrown: unknown
    try {
      Config({ database: { url: 'postgres://localhost/example' }, models: [], modules: [Module({ name: 'catalog', api: { reserve } })] })
    } catch (cause) { thrown = cause }
    expect(diagnosticFromError(thrown, '/project')).toMatchObject({
      code: 'INVALID_CONFIG', subject: `operations.catalog.reserve.access.${key}`, suggestion: 'documents:write',
    })
    expect(diagnosticFromError(thrown)).not.toHaveProperty('subject')
    expect(diagnosticFromError(thrown)).not.toHaveProperty('suggestion')
  }
})

test('offline validation applies runtime Outbox constraints without exposing source values', () => {
  const database = { url: 'postgres://localhost/example' }
  const valid = { source: 'https://museum.test', targets: [] }
  expect(() => Config({ database, delivery: { outbox: valid } })).not.toThrow()
  for (const change of [{ source: 'museum' }, { source: 'https://museum.test/?token=PRIVATE_SENTINEL' },
    { targets: ['site'] }, { dispatchTimeoutMs: 300001 }]) {
    let thrown: unknown
    try { Config({ database, delivery: { outbox: { ...valid, ...change } } }) } catch (error) { thrown = error }
    expect(diagnosticFromError(thrown, '/project')).toMatchObject({ code: 'INVALID_CONFIG', subject: 'delivery.outbox' })
    expect(String(thrown)).not.toContain('PRIVATE_SENTINEL')
  }
})
