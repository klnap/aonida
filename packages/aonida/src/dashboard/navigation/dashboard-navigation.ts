import type { ComponentType } from 'react'
import type { DashboardActionContext, DashboardActionIcon, DashboardExtension } from '../extensions/dashboard-actions.js'
import type { DashboardMessageKey } from '../i18n/types.js'
import { dashboardSegmentPattern, isDashboardReservedSegment } from './dashboard-routes.js'
import type { DashboardModel } from 'aonida/contracts/dashboard'

export interface DashboardSettingsPlacement {
  readonly group: 'general' | 'access' | 'integrations' | 'system'
  /** Sort order within the settings group. */
  readonly order?: number
}

export interface DashboardPage {
  /** Stable destination identity used by navigation references. */
  readonly id: string
  /** A static path such as "/analytics", or a registered settings path such as "/settings/storage". */
  readonly path: string
  readonly label: string
  readonly labelKey?: DashboardMessageKey
  readonly icon?: DashboardActionIcon
  readonly component: ComponentType
  readonly settings?: DashboardSettingsPlacement
  /** UI discovery hint only; the route must still enforce authorization. */
  readonly available?: (context: DashboardActionContext) => boolean
}

export type DashboardDestinationRef =
  | { readonly model: string }
  | { readonly page: string }
  | { readonly extension: string; readonly route: string }
  | { readonly system: 'home' | 'media' | 'health' | 'trash' | 'playground' }

export interface DashboardNavigationItem {
  /** Stable identity for this occurrence. Repeated destinations need distinct ids for durable UI state. */
  readonly id?: string
  readonly destination?: DashboardDestinationRef
  readonly label?: string
  readonly labelKey?: DashboardMessageKey
  readonly icon?: DashboardActionIcon
  readonly children?: readonly DashboardNavigationItem[]
  /** Defaults to true for items with children. False makes a parent non-expandable. */
  readonly collapsible?: boolean
}

export interface DashboardNavigationSection {
  readonly id: string
  readonly label: string
  readonly labelKey?: DashboardMessageKey
  readonly icon: DashboardActionIcon
  readonly items?: readonly DashboardNavigationItem[]
  readonly landing?: DashboardDestinationRef
}

export type DashboardNavigation =
  | { readonly items: readonly DashboardNavigationItem[]; readonly sections?: never }
  | { readonly sections: readonly DashboardNavigationSection[]; readonly items?: never }

export interface DashboardNavigationConfig {
  readonly navigation?: DashboardNavigation | undefined
  readonly home?: ComponentType | undefined
  readonly pages?: readonly DashboardPage[]
}

export interface CompiledDashboardNavigationItem {
  readonly id: string
  readonly destinationKey?: string
  readonly label?: string
  readonly labelKey?: DashboardMessageKey
  readonly icon?: DashboardActionIcon
  readonly collapsible: boolean
  readonly children: readonly CompiledDashboardNavigationItem[]
}

export interface CompiledDashboardNavigationSection {
  readonly id: string
  readonly label: string
  readonly labelKey?: DashboardMessageKey
  readonly icon: DashboardActionIcon
  readonly landing?: string
  readonly items: readonly CompiledDashboardNavigationItem[]
}

export interface CompiledDashboardNavigation {
  readonly mode: 'automatic' | 'items' | 'sections'
  readonly items: readonly CompiledDashboardNavigationItem[]
  readonly sections: readonly CompiledDashboardNavigationSection[]
  readonly pages: readonly DashboardPage[]
}

export interface CompileDashboardNavigationInput extends DashboardNavigationConfig {
  readonly models: readonly DashboardModel[]
  readonly extensions?: readonly DashboardExtension[]
}

/** Drop links to registered but inaccessible pages. Unknown destinations still fail validation. */
export function filterModuleNavigation(
  navigation: DashboardNavigation | undefined, models: readonly DashboardModel[], administrator: boolean,
  extensions: readonly DashboardExtension[], pages: readonly DashboardPage[],
) {
  if (!navigation) return undefined
  const visible = new Set(pages.map(page => page.id))
  const hidden = new Set(extensions.flatMap(extension =>
    (extension.pages ?? []).filter(page => !visible.has(page.id)).map(page => page.id)))
  if (administrator && !hidden.size) return navigation
  return filterDashboardNavigationModels(navigation, models, hidden, !administrator)
}

/** Remove configured links unavailable to this authenticated actor before validating navigation. */
export function filterDashboardNavigationModels(
  navigation: DashboardNavigation | undefined,
  models: readonly DashboardModel[],
  hiddenPages: ReadonlySet<string> = new Set(),
  filterModels = true,
): DashboardNavigation | undefined {
  if (!navigation) return undefined
  const available = new Set(models.map(model => model.id))
  const keepDestination = (destination: DashboardDestinationRef | undefined): boolean =>
    !destination || (('page' in destination) ? !hiddenPages.has(destination.page)
      : !filterModels || !('model' in destination) || available.has(destination.model))
  let count = 0
  const filterItems = (items: readonly DashboardNavigationItem[], depth = 1): DashboardNavigationItem[] => items.flatMap(item => {
    if (depth > maxDepth) return configurationError('navigation', `navigation exceeds the maximum depth of ${maxDepth}.`)
    if (++count > maxItems) return configurationError('navigation', `navigation exceeds the maximum of ${maxItems} items.`)
    const destinationAvailable = keepDestination(item.destination)
    const children = item.children ? filterItems(item.children, depth + 1) : undefined
    if ((!item.destination || !destinationAvailable) && !children?.length) return []
    // A model supplied the implicit label. Its accessible children can stand on their own.
    if (!destinationAvailable && item.label === undefined && item.labelKey === undefined) return children ?? []
    const { destination: _destination, children: _children, ...rest } = item
    return [{ ...rest, ...(item.destination && destinationAvailable ? { destination: item.destination } : {}), ...(children ? { children } : {}) }]
  })

  if ('items' in navigation && navigation.items) return { items: filterItems(navigation.items) }
  if (!('sections' in navigation) || !navigation.sections) return navigation
  const sections = navigation.sections.flatMap(section => {
    const landing = keepDestination(section.landing) ? section.landing : undefined
    const items = section.items ? filterItems(section.items) : undefined
    if (!landing && !items?.length) return []
    const { landing: _landing, ...rest } = section
    return [{ ...rest, ...(landing ? { landing } : {}), ...(items ? { items } : {}) }]
  })
  return sections.length ? { sections } : undefined
}

const stableIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const maxDepth = 6
const maxItems = 256

export function dashboardDestinationKey(ref: DashboardDestinationRef): string {
  if ('model' in ref) return `model:${ref.model}`
  if ('page' in ref) return `page:${ref.page}`
  if ('extension' in ref) return `extension:${ref.extension}/${ref.route}`
  return `system:${ref.system}`
}

function configurationError(path: string, reason: string): never {
  throw new Error(`Invalid Dashboard navigation at ${path}: ${reason}`)
}

function isComponent(value: unknown): boolean {
  return typeof value === 'function' || Boolean(value && typeof value === 'object' && '$$typeof' in value)
}

function resolveDestination(
  ref: DashboardDestinationRef,
  models: ReadonlyMap<string, DashboardModel>,
  pages: ReadonlyMap<string, DashboardPage>,
  extensions: ReadonlyMap<string, DashboardExtension>,
  path: string,
): string {
  if (!ref || typeof ref !== 'object') return configurationError(path, 'expected a registered destination reference.')
  const keys = Object.keys(ref)
  if ('model' in ref) {
    if (keys.length !== 1 || typeof ref.model !== 'string') return configurationError(path, 'model references must contain only a model identifier.')
    const model = models.get(ref.model)
    if (!model) return configurationError(path, `unknown model "${ref.model}".`)
    return dashboardDestinationKey(ref)
  }
  if ('page' in ref) {
    if (keys.length !== 1 || typeof ref.page !== 'string') return configurationError(path, 'page references must contain only a page identifier.')
    const page = pages.get(ref.page)
    if (!page) return configurationError(path, `unknown page "${ref.page}".`)
    return dashboardDestinationKey(ref)
  }
  if ('extension' in ref) {
    if (keys.length !== 2 || typeof ref.extension !== 'string' || typeof ref.route !== 'string') return configurationError(path, 'extension references require an extension id and route id.')
    const extension = extensions.get(ref.extension)
    const route = extension?.routes?.find(candidate => candidate.id === ref.route)
    if (!extension || !route) return configurationError(path, `unknown extension route "${ref.extension}.${ref.route}".`)
    return dashboardDestinationKey(ref)
  }
  if ('system' in ref) {
    if (keys.length !== 1 || !['home', 'media', 'health', 'trash', 'playground'].includes(ref.system)) return configurationError(path, 'unknown system destination.')
    return dashboardDestinationKey(ref)
  }
  return configurationError(path, 'expected exactly one registered destination kind.')
}

/** Pages the Dashboard registers itself. Only these may use the reserved segment their route owns; the Dashboard always appends them, so a consumer page with the same id is a duplicate. */
const builtInPageSegments: Readonly<Record<string, string>> = {
  'settings-locales': 'settings',
  'account-settings': 'account',
  'access-management': 'access-management',
  'notifications-inbox': 'inbox',
  'content-calendar': 'content-calendar',
}

function pageSegment(page: DashboardPage, errorPath: string): string {
  const { path, id } = page
  if (typeof path !== 'string') return configurationError(errorPath, 'page path must be a string.')
  if (!path.startsWith('/')) return configurationError(errorPath, 'page path must start with a slash, for example "/analytics".')
  const segment = path.slice(1)
  if (page.settings && path.startsWith('/settings/')) {
    if (!segment.split('/').every(part => dashboardSegmentPattern.test(part))) {
      return configurationError(errorPath, 'settings path must contain safe static segments, for example "/settings/storage".')
    }
    return segment
  }
  if (!dashboardSegmentPattern.test(segment) || segment.includes('/') || segment === '.' || segment === '..') {
    return configurationError(errorPath, 'page path must contain exactly one safe static segment, for example "/analytics".')
  }
  if (isDashboardReservedSegment(segment) && builtInPageSegments[id] !== segment) return configurationError(errorPath, `path segment "${segment}" is owned by a built-in Dashboard route.`)
  return segment
}

function compileItems(
  items: readonly DashboardNavigationItem[],
  parentPath: string,
  depth: number,
  models: ReadonlyMap<string, DashboardModel>,
  pages: ReadonlyMap<string, DashboardPage>,
  extensions: ReadonlyMap<string, DashboardExtension>,
  counters: { count: number },
  stack: ReadonlySet<DashboardNavigationItem>,
  explicitIds: Set<string>,
): readonly CompiledDashboardNavigationItem[] {
  if (!Array.isArray(items)) return configurationError(parentPath, 'items must be an array.')
  if (depth > maxDepth) return configurationError(parentPath, `navigation exceeds the maximum depth of ${maxDepth}.`)
  return items.map((item, index) => {
    const path = `${parentPath}[${index}]`
    counters.count += 1
    if (counters.count > maxItems) return configurationError(path, `navigation exceeds the maximum of ${maxItems} items.`)
    if (!item || typeof item !== 'object') return configurationError(path, 'expected a navigation item.')
    if (stack.has(item)) return configurationError(path, 'navigation contains a cyclic item reference.')
    if (item.id !== undefined) {
      if (typeof item.id !== 'string' || !stableIdPattern.test(item.id)) return configurationError(`${path}.id`, 'expected a stable id using letters, numbers, dot, underscore, colon or hyphen.')
      if (explicitIds.has(item.id)) return configurationError(`${path}.id`, `duplicate navigation occurrence id "${item.id}".`)
      explicitIds.add(item.id)
    }
    if (item.label !== undefined && (typeof item.label !== 'string' || item.label.trim() === '')) return configurationError(`${path}.label`, 'label must be a non-empty string when provided.')
    if (item.labelKey !== undefined && typeof item.labelKey !== 'string') return configurationError(`${path}.labelKey`, 'expected a Dashboard translation key.')
    if (item.icon !== undefined && !isComponent(item.icon)) return configurationError(`${path}.icon`, 'expected a React icon component.')
    if (item.collapsible !== undefined && typeof item.collapsible !== 'boolean') return configurationError(`${path}.collapsible`, 'expected a boolean.')
    if (item.destination === undefined && (!item.children?.length || item.label === undefined && item.labelKey === undefined)) {
      return configurationError(path, 'a destination-less group needs a label and at least one child.')
    }
    if (item.children !== undefined && !Array.isArray(item.children)) return configurationError(`${path}.children`, 'children must be an array.')
    const destinationKey = item.destination !== undefined
      ? resolveDestination(item.destination, models, pages, extensions, `${path}.destination`) : undefined
    const occurrence = destinationKey ? `${destinationKey}@${index}` : `group@${index}`
    const id = item.id ? `id:${item.id}` : parentPath ? `${parentPath}/${occurrence}` : occurrence
    const nextStack = new Set(stack)
    nextStack.add(item)
    const children = item.children?.length
      ? compileItems(item.children, id, depth + 1, models, pages, extensions, counters, nextStack, explicitIds)
      : []
    return {
      id,
      ...(destinationKey ? { destinationKey } : {}),
      ...(item.label ? { label: item.label } : {}),
      ...(item.labelKey ? { labelKey: item.labelKey } : {}),
      ...(item.icon ? { icon: item.icon } : {}),
      collapsible: item.collapsible ?? Boolean(children.length),
      children,
    }
  })
}

/** Validate and resolve code-first Dashboard destinations without creating a second route registry. */
export function compileDashboardNavigation(input: CompileDashboardNavigationInput): CompiledDashboardNavigation {
  const modelMap = new Map<string, DashboardModel>()
  const modelSegments = new Map<string, DashboardModel>()
  for (const model of input.models) {
    if (!model.id || modelMap.has(model.id)) configurationError('models', `invalid or duplicate model identifier "${model.id}".`)
    if (!dashboardSegmentPattern.test(model.id)) configurationError(`models.${model.id}`, 'model identifiers must fit in one URL path segment.')
    if (isDashboardReservedSegment(model.id)) configurationError(`models.${model.id}`, `route segment "${model.id}" is owned by a built-in Dashboard route.`)
    const segment = model.id.toLowerCase()
    if (modelSegments.has(segment)) configurationError(`models.${model.id}`, `model route collides with "${modelSegments.get(segment)!.id}".`)
    modelSegments.set(segment, model)
    modelMap.set(model.id, model)
  }

  const pageMap = new Map<string, DashboardPage>()
  const pageSegments = new Map<string, string>()
  for (const [index, page] of (input.pages ?? []).entries()) {
    if (!page || typeof page !== 'object' || typeof page.id !== 'string' || !stableIdPattern.test(page.id) || !isComponent(page.component)) configurationError(`pages[${index}]`, 'a page requires a stable id and React component.')
    if (pageMap.has(page.id)) configurationError(`pages[${index}].id`, `duplicate page id "${page.id}".`)
    const segment = pageSegment(page, `pages[${index}].path`)
    const existingModel = modelSegments.get(segment.toLowerCase())
    if (existingModel) configurationError(`pages[${index}].path`, `path collides with model route "${existingModel.id}".`)
    if (pageSegments.has(segment.toLowerCase())) configurationError(`pages[${index}].path`, `path collides with page "${pageSegments.get(segment.toLowerCase())}".`)
    if (typeof page.label !== 'string' || page.label.trim() === '') configurationError(`pages[${index}].label`, 'page label must be non-empty.')
    if (page.labelKey !== undefined && typeof page.labelKey !== 'string') configurationError(`pages[${index}].labelKey`, 'expected a Dashboard translation key.')
    if (page.available !== undefined && typeof page.available !== 'function') configurationError(`pages[${index}].available`, 'expected a function.')
    pageMap.set(page.id, page)
    pageSegments.set(segment.toLowerCase(), page.id)
  }

  const extensionMap = new Map<string, DashboardExtension>()
  for (const extension of input.extensions ?? []) {
    if (!extension || typeof extension.id !== 'string' || extensionMap.has(extension.id)) configurationError('extensions', `invalid or duplicate extension "${extension?.id}".`)
    extensionMap.set(extension.id, extension)
  }
  if (input.home !== undefined && !isComponent(input.home)) configurationError('home', 'expected a React component.')
  const navigation = input.navigation
  if (!navigation) {
    return { mode: 'automatic', items: [], sections: [], pages: input.pages ?? [] }
  }

  const counters = { count: 0 }
  const explicitIds = new Set<string>()
  if (navigation.items !== undefined && navigation.sections !== undefined) configurationError('navigation', 'choose items or sections.')
  if (navigation.items !== undefined) {
    return {
      mode: 'items',
      items: compileItems(navigation.items, '', 1, modelMap, pageMap, extensionMap, counters, new Set(), explicitIds),
      sections: [],
      pages: input.pages ?? [],
    }
  }
  if (!('sections' in navigation) || !Array.isArray(navigation.sections)) configurationError('navigation', 'provide either items or sections.')
  if (navigation.sections.length < 1 || navigation.sections.length > 24) configurationError('navigation.sections', 'provide between 1 and 24 sections.')
  const sectionsSeen = new Set<string>()
  const sections = navigation.sections.map((section, index): CompiledDashboardNavigationSection => {
    const path = `navigation.sections[${index}]`
    if (!section || typeof section.id !== 'string' || !stableIdPattern.test(section.id) || sectionsSeen.has(section.id)) configurationError(`${path}.id`, 'expected a unique stable section id.')
    if (typeof section.label !== 'string' || section.label.trim() === '') configurationError(`${path}.label`, 'section label must be non-empty.')
    if (!isComponent(section.icon)) configurationError(`${path}.icon`, 'expected a React icon component.')
    sectionsSeen.add(section.id)
    const landing = section.landing === undefined ? undefined : resolveDestination(section.landing, modelMap, pageMap, extensionMap, `${path}.landing`)
    if (section.items !== undefined && !Array.isArray(section.items)) configurationError(`${path}.items`, 'items must be an array.')
    if (!landing && !section.items?.length) configurationError(path, 'a section requires items or a landing destination.')
    if (section.labelKey !== undefined && typeof section.labelKey !== 'string') configurationError(`${path}.labelKey`, 'expected a Dashboard translation key.')
    return {
      id: section.id,
      label: section.label,
      ...(section.labelKey ? { labelKey: section.labelKey } : {}),
      icon: section.icon,
      ...(landing ? { landing } : {}),
      items: compileItems(section.items ?? [], `section:${section.id}`, 1, modelMap, pageMap, extensionMap, counters, new Set(), explicitIds),
    }
  })
  return { mode: 'sections', items: [], sections, pages: input.pages ?? [] }
}
