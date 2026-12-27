import { expect, test } from 'vite-plus/test'
import { moduleDashboard } from './module-dashboard.js'
import { Module } from '../models/types.js'

test('browser entries follow declared dependencies and omit disabled and server-only modules', () => {
  const result = moduleDashboard([
    Module({ name: 'shop', dashboardEntry: '@example/shop/dashboard', modules: { required: ['catalog'] } }),
    Module({ name: 'catalog', dashboardEntry: 'example/catalog.js' }),
    Module({ name: 'unused', dashboardEntry: 'example/unused' })({ enabled: false }),
  ])
  expect(result.imports).toContain('aonida/dashboard/modules/auth')
  expect(result.imports).not.toContain('unused')
  expect(result.imports).not.toContain('rbac')
  expect(result.imports.indexOf('example/catalog.js')).toBeLessThan(result.imports.indexOf('@example/shop/dashboard'))
  expect(result.dependencies.shop).toEqual(['catalog'])
  expect(result.checks).toContain('Dashboard entry owner mismatch: shop')
})

test('Dashboard specifiers cannot select files, URLs, query loaders or injected code', () => {
  for (const dashboardEntry of ['../auth', '/file.js', 'node:fs', 'pkg/../secret', 'pkg/view?raw', 'pkg/x";evil()', 'https://host/path'])
    expect(() => moduleDashboard([{ name: 'shop', dashboardEntry }])).toThrow('package subpath')
})
