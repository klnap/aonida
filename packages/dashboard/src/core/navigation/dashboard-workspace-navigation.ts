import { IconCode as Code, IconHeart as Heart, IconHome as House, IconLibraryPhoto as Images, IconTrash as Trash } from '@tabler/icons-react'
import type { TFunction } from 'i18next'
import { dashboardModelIcon } from '../extensions/dashboard-actions.js'
import type { DashboardActionContext, DashboardActionIcon, DashboardExtension } from '../extensions/dashboard-actions.js'
import { dashboardDestinationKey } from './dashboard-navigation.js'
import type { CompiledDashboardNavigation, CompiledDashboardNavigationItem, DashboardDestinationRef } from './dashboard-navigation.js'
import type { WorkspaceNavigationEntry } from '../workspace/dashboard-productivity.js'
import type { DashboardBootstrap } from '@aonida/backend/dashboard-contract'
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
  const register = (ref: DashboardDestinationRef, entry: Omit<WorkspaceNavigationEntry, 'id'>) => {
    const id = dashboardDestinationKey(ref)
    entries.set(id, { ...entry, id })
  }
  register({ system: 'home' }, { label: t('navigation.dashboard'), icon: House, value: { kind: 'home' } })
  if (available.media) register({ system: 'media' }, { label: t('navigation.media'), icon: Images, value: { kind: 'media' } })
  if (available.health) register({ system: 'health' }, { label: t('navigation.contentHealth'), icon: Heart, value: { kind: 'health' } })
  if (available.trash) register({ system: 'trash' }, { label: t('navigation.trash'), icon: Trash, value: { kind: 'trash' } })
  if (playground) register({ system: 'playground' }, { label: t('navigation.playground'), icon: Code, value: { kind: 'playground' } })
  for (const model of available.models) register({ model: model.id }, {
    label: model.labels?.plural ?? model.label,
    icon: dashboardModelIcon(model, icons),
    value: { kind: 'model', model: model.id, singleton: model.singleton },
  })
  for (const extension of extensions) {
    for (const route of extension.routes ?? []) {
      if (route.available?.(context) === false) continue
      register({ extension: extension.id, route: route.id }, {
        label: t(route.label, { defaultValue: t('productivity.commandNotAvailable') }),
        icon: Code,
        value: { kind: 'extension', path: `${extension.id}/${route.id}` },
      })
    }
  }
  for (const page of registry.pages) if (page.available?.(context) !== false) register({ page: page.id }, {
    label: page.labelKey ? t(page.labelKey, { defaultValue: page.label }) : page.label,
    icon: page.icon ?? Code,
    value: { kind: 'page', path: page.path.slice(1) },
  })

  function project(nodes: readonly CompiledDashboardNavigationItem[]): WorkspaceNavigationItem[] {
    return nodes.flatMap(node => {
      const children = project(node.children)
      const destination = node.destinationKey ? entries.get(node.destinationKey) : undefined
      if (node.destinationKey && !destination) return children
      if (!destination && !children.length) return []
      const label = node.label ?? destination?.label ?? ''
      return [{
        id: node.id, label: node.labelKey ? t(node.labelKey, { defaultValue: label }) : label,
        icon: node.icon ?? destination?.icon, destination, collapsible: node.collapsible, children,
      }]
    })
  }
  const direct = (entry: WorkspaceNavigationEntry): WorkspaceNavigationItem => ({
    id: entry.id, label: entry.label, icon: entry.icon, destination: entry, collapsible: false, children: [],
  })
  const automatic = registry.mode === 'automatic'
  const defaults = [...entries.values()].filter(entry => entry.value.kind !== 'home' && entry.value.kind !== 'playground')
  const items = automatic ? defaults.map(direct) : project(registry.items)
  const sections = registry.sections.flatMap(section => {
    const rows = project(section.items)
    const landing = section.landing ? entries.get(section.landing) : undefined
    if (!rows.length && !landing) return []
    const items = rows.length ? rows : [direct(landing!)]
    const destinations = [...new Set([...(landing ? [landing.id] : []), ...navigationDestinations(items).map(entry => entry.id)])]
    return [{
      id: section.id,
      label: section.labelKey ? t(section.labelKey, { defaultValue: section.label }) : section.label,
      icon: section.icon, items, destinations, landing: landing?.id,
    }]
  })
  const settings = entries.get('page:settings-locales')
  if (settings) {
    if (registry.mode === 'sections') {
      sections.push({ id: 'built-in-settings', label: settings.label, icon: settings.icon ?? Code,
        items: [direct(settings)], destinations: [settings.id], landing: settings.id })
    } else if (!items.some(item => item.destination?.id === settings.id)) items.push(direct(settings))
  }
  return { entries, items, sections }
}
