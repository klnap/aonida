import { expect, test } from 'vite-plus/test'
import { inspectorDeclaration } from './inspector-declaration.js'

test('creates a zone contribution with the selected scope filters', () => {
  expect(inspectorDeclaration('page.aside', { model: 'article', view: 'edit', field: 'slug' })).toBe(
    [
      "import type { DashboardExtension } from 'aonida/dashboard'",
      "import { MyDashboardContribution } from './my-dashboard-contribution'",
      '',
      'export const dashboardExtension = {',
      '  id: "my-dashboard-extension",',
      '  plan: [{',
      '    id: "my-dashboard-contribution",',
      "    operation: 'zone',",
      '    target: "page.aside",',
      '    component: MyDashboardContribution,',
      '    models: ["article"],',
      '    views: ["edit"],',
      '    fields: ["slug"],',
      '  }],',
      '} satisfies DashboardExtension',
    ].join('\n'),
  )
})

test('uses replace for an element target and omits unused filters', () => {
  const declaration = inspectorDeclaration('page.title', { model: 'article' })
  expect(declaration).toContain("operation: 'replace'")
  expect(declaration).toContain('models: ["article"]')
  expect(declaration).not.toContain('views:')
  expect(declaration).not.toContain('fields:')
})

test('escapes scope values and rejects unsafe target or filter values', () => {
  expect(inspectorDeclaration('app.docs', { model: 'article", evil: true' })).toContain(
    'models: ["article\\", evil: true"]',
  )
  expect(() => inspectorDeclaration('page.title\nmalicious')).toThrow()
  expect(() => inspectorDeclaration('page.title', { model: '  ' })).toThrow()
})
