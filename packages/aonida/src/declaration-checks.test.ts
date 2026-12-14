import { z } from 'zod'
import { expect, test } from 'vite-plus/test'
import { suggestion } from './declaration-checks.js'
import { defineConfig } from './application/config.js'
import { diagnosticFromError } from './execution/health.js'
import { defineModel, reference, text } from './models/declarations.js'

test('offers one close registered name without resolving ambiguities or correcting input', () => {
  expect(suggestion('cateogry', ['category', 'tag'])).toBe('category')
  expect(suggestion('post', ['posts', 'cost'])).toBeUndefined()
  expect(suggestion('moduels', ['models', 'modules'])).toBeUndefined()
  expect(suggestion('unrelated', ['category'])).toBeUndefined()
})

test('only local inspection receives registry hints', () => {
  const database = { url: 'postgres://localhost/example' }
  const category = defineModel({ name: 'category', fields: { title: text() } })
  const product = defineModel({ name: 'product', fields: { category: reference({ to: 'cateogry' }) } })
  const cases = [
    [{ database, moduless: ['private'] }, 'modules'],
    [{ database, authentication: { requireEmailCdoe: true } }, 'requireEmailCode'],
    [{ database, models: [category, product] }, 'category'],
    [{ database, modules: [{ name: 'catalog' }, { name: 'shop', modules: { required: ['catlaog'] } }] }, 'catalog'],
  ] as const
  for (const [input, expected] of cases) {
    let thrown: unknown
    try { defineConfig(input as never) } catch (cause) { thrown = cause }
    expect(diagnosticFromError(thrown, '/project')).toMatchObject({ suggestion: expected })
    expect(diagnosticFromError(thrown).suggestion).toBeUndefined()
    expect(JSON.stringify(thrown)).not.toMatch(/private|suggestion/)
  }
})

test('only local diagnostics locate unregistered operation permissions', () => {
  for (const key of ['permission', 'additionalPermissions'] as const) {
    const access = key === 'permission' ? { permission: 'documents:wrtie' }
      : { permission: 'documents:read', additionalPermissions: ['documents:wrtie'] }
    const operation = { name: 'catalog.reserve', input: z.object({}), access, run: () => undefined }
    let thrown: unknown
    try {
      defineConfig({ database: { url: 'postgres://localhost/example' }, models: [], modules: [{ name: 'catalog', operations: [operation] }] } as never)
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
  expect(() => defineConfig({ database, delivery: { outbox: valid } })).not.toThrow()
  for (const change of [{ source: 'museum' }, { source: 'https://museum.test/?token=PRIVATE_SENTINEL' },
    { targets: ['site'] }, { dispatchTimeoutMs: 300001 }]) {
    let thrown: unknown
    try { defineConfig({ database, delivery: { outbox: { ...valid, ...change } } }) } catch (error) { thrown = error }
    expect(diagnosticFromError(thrown, '/project')).toMatchObject({ code: 'INVALID_CONFIG', subject: 'delivery.outbox' })
    expect(String(thrown)).not.toContain('PRIVATE_SENTINEL')
  }
})
