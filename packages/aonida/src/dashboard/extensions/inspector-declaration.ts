import { targetKind } from './plan-targets.js'

export interface InspectorDeclarationScope {
  readonly model?: string
  readonly view?: string
  readonly field?: string
}

function quote(value: string, label: string) {
  if (!value.trim() || /[\r\n\0]/.test(value)) {
    throw new Error(`Expected a non-empty single-line ${label}`)
  }
  return JSON.stringify(value)
}

/** Create a minimal public Dashboard plan entry for the selected target. */
export function inspectorDeclaration(target: string, scope: InspectorDeclarationScope = {}) {
  if (!target.trim() || /[\r\n\0]/.test(target)) {
    throw new Error('Expected a non-empty single-line Dashboard target')
  }

  const operation = targetKind(target) === 'zone' ? 'zone' : 'replace'
  const filters = Object.entries(scope)
    .filter((entry): entry is [keyof InspectorDeclarationScope, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}s: [${quote(value, key)}]`)

  return [
    `import type { DashboardExtension } from 'aonida/dashboard'`,
    `import { MyDashboardContribution } from './my-dashboard-contribution'`,
    '',
    'export const dashboardExtension = {',
    '  id: "my-dashboard-extension",',
    '  plan: [{',
    '    id: "my-dashboard-contribution",',
    `    operation: '${operation}',`,
    `    target: ${quote(target, 'Dashboard target')},`,
    '    component: MyDashboardContribution,',
    ...filters.map((filter) => `    ${filter},`),
    '  }],',
    '} satisfies DashboardExtension',
  ].join('\n')
}
