import { expect, test } from 'vite-plus/test'
import { Dashboard } from './dashboard-config.js'
import { bindDashboardModules, visibleExtensions } from '../extensions/slots.js'
import { registerDashboardExtensions } from '../extensions/dashboard-actions.js'
import { compileDashboardNavigation, filterModuleNavigation } from '../navigation/dashboard-navigation.js'
import { resolveWorkspaceNavigation } from '../navigation/dashboard-workspace-navigation.js'

const lending = { id: 'lending', label: 'Loan desk', component: () => null, path: '/lending',
  available: ({ permissions }) => permissions.includes('loans:statistics') }
const extension = Dashboard({ id: 'loans', pages: [lending] })
const all = registerDashboardExtensions(bindDashboardModules([extension], { loans: ['inventory'] }))
const navigation = { items: [{ destination: { page: 'lending' }, children: [{ destination: { system: 'home' } }] }] }

test('module pages participate in automatic and explicit navigation under current permissions', () => {
  const pages = visibleExtensions(all, ['loans']).flatMap(extension => extension.pages)
  for (const config of [navigation, undefined]) {
    const registry = compileDashboardNavigation({ pages, models: [], extensions: all,
      navigation: filterModuleNavigation(config, [], false, all, pages) })
    const labels = permissions => resolveWorkspaceNavigation(registry, { models: [] }, all,
      { permissions, stage: 'draft' }, false, {}, key => key).items.map(item => item.label)
    expect(labels([])).not.toContain('Loan desk')
    expect(labels(['loans:statistics'])).toContain('Loan desk')
  }
})

test('inaccessible module pages disappear without breaking children or concealing unknown page IDs', () => {
  const pages = visibleExtensions(all, []).flatMap(extension => extension.pages)
  const filter = config => filterModuleNavigation(config, [], false, all, pages)
  expect(filter(navigation).items).toEqual([{ destination: { system: 'home' } }])
  expect(filter({ sections: [{ id: 'loans', landing: { page: 'lending' } }] })).toBeUndefined()
  const unknown = filter({ items: [{ destination: { page: 'typo' } }] })
  expect(() => compileDashboardNavigation({ pages, models: [], navigation: unknown })).toThrow(/unknown page/)
})
