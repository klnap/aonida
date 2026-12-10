import { icons as dashboardIcons } from '../../components/icons.js'
import type { TFunction } from 'i18next'
import { dashboardModelIcon } from '../extensions/dashboard-actions.js'
import type { DashboardActionContext, DashboardActionIcon, DashboardExtension } from '../extensions/dashboard-actions.js'
import { dashboardDestinationKey } from './dashboard-navigation.js'
import type { CompiledDashboardNavigation, CompiledDashboardNavigationItem, DashboardDestinationRef, DashboardSettingsPlacement } from './dashboard-navigation.js'
import type { WorkspaceNavigationEntry } from '../workspace/dashboard-productivity.js'
import type { DashboardBootstrap } from '@aonida/runtime/dashboard-contract'
import { workspaceAccess } from '../workspace/workspace-access.js'

export interface WorkspaceNavigationItem {
  readonly id: string
  readonly label: string
  readonly icon?: DashboardActionIcon | undefined
  readonly destination?: WorkspaceNavigationEntry | undefined
  readonly collapsible: boolean
  readonly children: readonly WorkspaceNavigationItem[]
}

export function navigationDestinations(items: readonly WorkspaceNavigationItem[]): WorkspaceNavigationEntry[] {
  return items.flatMap(item => [...(item.destination ? [{ ...item.destination, label: item.label, icon: item.icon }] : []), ...navigationDestinations(item.children)])
}

export function resolveWorkspaceNavigation(
  registry: CompiledDashboardNavigation,
  bootstrap: DashboardBootstrap,
  extensions: readonly DashboardExtension[],
  context: DashboardActionContext,
  playground: boolean,
  icons: Readonly<Record<string, DashboardActionIcon>>,
  t: TFunction<'dashboard'>,
) {
  const available = workspaceAccess(bootstrap.models, context.stage)
  const entries = new Map<string, WorkspaceNavigationEntry>()
  const settings = new Map<string, DashboardSettingsPlacement>()
  const register = (ref: DashboardDestinationRef, entry: Omit<WorkspaceNavigationEntry, 'id'>) => {
    const id = dashboardDestinationKey(ref)
    entries.set(id, { ...entry, id })
  }
  register({ system: 'home' }, { label: t('navigation.dashboard'), icon: dashboardIcons.navigation.dashboard, value: { kind: 'home' } })
  if (bootstrap.models.some(model => model.upload)) register({ system: 'media' }, { label: t('navigation.media'), icon: dashboardIcons.navigation.media, value: { kind: 'media' } })
  if (available.health) register({ system: 'health' }, { label: t('navigation.contentHealth'), icon: dashboardIcons.navigation.contentHealth, value: { kind: 'health' } })
  if (available.trash) register({ system: 'trash' }, { label: t('navigation.trash'), icon: dashboardIcons.navigation.trash, value: { kind: 'trash' } })
  if (playground) register({ system: 'playground' }, { label: t('navigation.playground'), icon: dashboardIcons.navigation.playground, value: { kind: 'playground' } })
  for (const model of available.models) register({ model: model.id }, {
    label: model.labels?.plural ?? model.label,
    icon: dashboardModelIcon(model, icons),
    value: { kind: 'model', model: model.id, singleton: model.singleton },
  })
  for (const extension of extensions) {
    for (const route of extension.routes ?? []) {
      if (route.settings) settings.set(dashboardDestinationKey({ extension: extension.id, route: route.id }), route.settings)
      if (route.available?.(context) === false) continue
      register({ extension: extension.id, route: route.id }, {
        label: t(route.label, { defaultValue: t('productivity.commandNotAvailable') }),
        icon: route.icon ?? dashboardIcons.navigation.developer,
        value: { kind: 'extension', path: `${extension.id}/${route.id}`, ...(route.settings && { settings: true }) },
      })
    }
  }
  for (const page of registry.pages) {
    if (page.settings) settings.set(dashboardDestinationKey({ page: page.id }), page.settings)
    if (page.available?.(context) === false) continue
    register({ page: page.id }, {
      label: page.labelKey ? t(page.labelKey, { defaultValue: page.label }) : page.label,
      icon: page.icon ?? dashboardIcons.navigation.developer,
      value: { kind: 'page', path: page.path.slice(1), ...(page.settings && { settings: true }) },
    })
  }

  const utilityKeys = ['system:media', 'page:settings-locales']
  const nonEditorialKeys = new Set([...utilityKeys, 'page:account-settings', ...settings.keys()])
  function project(nodes: readonly CompiledDashboardNavigationItem[]): WorkspaceNavigationItem[] {
    return nodes.flatMap(node => {
      const children = project(node.children)
      const destination = node.destinationKey ? entries.get(node.destinationKey) : undefined
      if (node.destinationKey && (!destination || nonEditorialKeys.has(node.destinationKey))) return children
      if (!destination && !children.length) return []
      const label = node.label ?? destination?.label ?? ''
      return [{
        id: node.id, label: node.labelKey ? t(node.labelKey, { defaultValue: label }) : label,
        icon: node.icon ?? destination?.icon ?? dashboardIcons.content.folderOutline, destination, collapsible: node.collapsible, children,
      }]
    })
  }
  const direct = (entry: WorkspaceNavigationEntry): WorkspaceNavigationItem => ({
    id: entry.id, label: entry.label, icon: entry.icon, destination: entry, collapsible: false, children: [],
  })
  const automatic = registry.mode === 'automatic'
  const utilities = utilityKeys.flatMap(key => {
    const entry = entries.get(key)
    if (!entry) return []
    return [key === 'page:settings-locales'
      ? { ...direct(entry), label: t('navigation.settings'), icon: dashboardIcons.navigation.settings }
      : direct(entry)]
  })
  const settingsGroups = (['general', 'access', 'integrations', 'system'] as const).flatMap(group => {
    const items = [...entries.values()]
      .filter(entry => settings.get(entry.id)?.group === group)
      .sort((a, b) => (settings.get(a.id)?.order ?? 0) - (settings.get(b.id)?.order ?? 0))
      .map(direct)
    return items.length ? [{ group, items }] : []
  })
  // Upload collections remain registered and can be placed explicitly by consumers.
  const uploads = new Set(available.models.filter(model => model.upload).map(model => model.id))
  const defaults = [...entries.values()].filter(entry => !nonEditorialKeys.has(entry.id) &&
    entry.value.kind !== 'home' && entry.value.kind !== 'playground' && entry.value.kind !== 'health' && entry.value.kind !== 'trash' &&
    !(entry.value.kind === 'model' && uploads.has(entry.value.model)))
  for (const key of ['system:health', 'system:trash']) {
    const entry = entries.get(key)
    if (entry) defaults.push(entry)
  }
  const items = automatic ? defaults.map(direct) : project(registry.items)
  const sections = registry.sections.flatMap(section => {
    const rows = project(section.items)
    const landing = section.landing && !nonEditorialKeys.has(section.landing) ? entries.get(section.landing) : undefined
    if (!rows.length && !landing) return []
    const items = rows.length ? rows : [direct(landing!)]
    const destinations = [...new Set([...(landing ? [landing.id] : []), ...navigationDestinations(items).map(entry => entry.id)])]
    return [{
      id: section.id,
      label: section.labelKey ? t(section.labelKey, { defaultValue: section.label }) : section.label,
      icon: section.icon, items, destinations, landing: landing?.id,
    }]
  })
  const editorialDestinations = new Set([
    ...navigationDestinations(items).map(entry => entry.id),
    ...sections.flatMap(section => section.destinations),
  ])
  const searchDestinations = [...entries.values()]
    .filter(entry => entry.value.kind !== 'model' || !uploads.has(entry.value.model) || editorialDestinations.has(entry.id))
    .map(entry => settings.has(entry.id) ? { ...entry, detail: t('settings.title') } : entry)
  return { entries, items, sections, utilities, searchDestinations, settings, settingsGroups }
}
