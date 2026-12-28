import { compileDashboardPlan } from './plan.js'
import type { DashboardPlanTarget } from './plan-targets.js'
export { dashboardPlanTargets, dashboardPlanTargetInventory, type DashboardPlanTarget } from './plan-targets.js'
import { normalizeSlots, slotRegistry } from './slots.js'
import type { DashboardSlots, Position, SlotOverrides } from './slots.js'
import type { DashboardModelContributions } from './model-contributions.js'
import type { DashboardViews } from './dashboard-views.js'
import type { DashboardPage } from '../navigation/dashboard-navigation.js'
import { createContext, useContext } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { icons as dashboardIcons } from '../components/icons.js'
import type { CustomFieldEditor } from './custom-fields.js'
import type { DashboardSettingsPlacement } from '../navigation/dashboard-navigation.js'
import type { DashboardMessageKey } from '../i18n/types.js'
import type { DashboardInspectorExtension } from './inspector-extensions.js'
import type { DashboardModel } from 'aonida/contracts/dashboard'

export type DashboardActionSurface = 'dashboard' | 'collection' | 'document'

export interface DashboardActionContext {
  /** Supplied for page and route availability. Presentation hints only. */
  readonly permissions?: readonly string[]
  readonly administrator?: boolean
  readonly surface: DashboardActionSurface
  readonly stage: 'draft' | 'published'
  readonly model?: string | undefined
  readonly documentId?: string | undefined
  readonly locale?: string | undefined
  readonly allLocales?: boolean
  readonly canWrite: boolean
}

export type DashboardActionIcon = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

export const DashboardModelIconsContext = createContext<Readonly<Record<string, DashboardActionIcon>>>({})

export function dashboardModelIcon(model: DashboardModel, icons: Readonly<Record<string, DashboardActionIcon>>) {
  if (Object.hasOwn(icons, model.id)) return icons[model.id]!
  return model.upload ? dashboardIcons.content.images : model.singleton ? dashboardIcons.content.singleton : dashboardIcons.content.collection
}

type ShortcutLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' |
  'N' | 'O' | 'P' | 'Q' | 'R' | 'S' | 'T' | 'U' | 'V' | 'W' | 'X' | 'Y' | 'Z'
type ExtensionShortcut = `Mod+Shift+${ShortcutLetter}`
export type DashboardShortcut = 'Mod+K' | 'Mod+/' | 'Mod+Enter' | 'Mod+S' | ExtensionShortcut | readonly [ShortcutLetter, ShortcutLetter]

export interface DashboardAction {
  readonly id: string
  readonly label: DashboardMessageKey | `modules.${string}.${string}`
  readonly icon?: DashboardActionIcon
  readonly shortcut?: ExtensionShortcut
  readonly contexts?: readonly DashboardActionSurface[]
  readonly requires?: 'write'
  readonly available?: (context: DashboardActionContext) => boolean
  readonly run: (context: DashboardActionContext) => void | Promise<void>
}

/** Single-key hints handed to the native selection CommandBar. */
export type CommandBarShortcut = 'B' | 'D' | 'R' | 'Escape'

export interface RegisteredPageAction extends DashboardAction {
  readonly commandBarShortcut?: CommandBarShortcut
  readonly destructive?: boolean
}

export interface DashboardExtensionRoute {
  /** Optional detail view under this route, with the same availability check. */
  readonly record?: ComponentType<{ readonly documentId: string }>
  readonly id: string
  readonly label: `modules.${string}.${string}`
  readonly component: ComponentType
  readonly icon?: DashboardActionIcon
  readonly settings?: DashboardSettingsPlacement
  readonly available?: (context: DashboardActionContext) => boolean
}

/** A trusted React contribution rendered as a movable item on the Dashboard Home surface. */
export interface DashboardHomeWidgetProps {
  readonly stage: 'draft' | 'published'
  readonly locale?: string | undefined
}
export interface DashboardHomeWidget {
  readonly id: string
  readonly label: `modules.${string}.${string}`
  readonly component: ComponentType<DashboardHomeWidgetProps>
  readonly required?: boolean
}

/** Safe, read-only view context passed to additive Dashboard contributions. */
export interface DashboardInjectionContext {
  readonly model?: string | undefined
  readonly documentId?: string | undefined
  readonly locale?: string | undefined
  readonly stage?: 'draft' | 'published' | undefined
  readonly view?: string
  readonly field?: string
  readonly schemaField?: string | undefined
  readonly selection?: readonly string[]
  readonly query?: string
  readonly revision?: number
  readonly canWrite?: boolean
}

/** Applications can augment this interface to type their own named injection zones. */
export interface DashboardInjectionZoneContexts {}

export type DashboardInjectionZoneName =
  | DashboardPlanTarget
  | 'application.header' | 'application.footer' | 'application.utilities' | 'application.overlays'
  | 'navigation.before' | 'navigation.after' | 'navigation.utilities' | 'navigation.footer'
  | 'home.before' | 'home.main' | 'home.after'
  | 'collection.before' | 'collection.header' | 'collection.toolbar' | 'collection.actions' | 'collection.table' | 'collection.after'
  | 'document.before' | 'document.after' | 'document.inspector' | 'document.header' | 'document.actions' | 'document.main.before' | 'document.main.after'
  | 'document.aside.before' | 'document.aside' | 'document.aside.after' | 'document.footer'
  | 'field.before' | 'field.actions' | 'field.after' | 'editor.toolbar' | 'editor.panel' | 'editor.footer'
  | 'media.before' | 'media.after' | 'account.before' | 'account.after' | 'settings.before' | 'settings.after'
  | 'notifications.before' | 'notifications.after'
  | Extract<keyof DashboardInjectionZoneContexts, string> | (string & {})

export type DashboardInjectionContextFor<Zone extends string> = Zone extends keyof DashboardInjectionZoneContexts
  ? DashboardInjectionZoneContexts[Zone]
  : DashboardInjectionContext

export interface DashboardWidget<Context = DashboardInjectionContext> extends Position {
  readonly permission?: string
  readonly optional?: boolean
  readonly id: string
  readonly zone: DashboardInjectionZoneName
  readonly component: ComponentType<{ readonly context: Context }>
  readonly models?: readonly string[]
  readonly views?: readonly string[]
  readonly fields?: readonly string[]
  readonly available?: (context: Context) => boolean
}

export type DashboardPlanOperation = 'zone' | 'configure' | 'wrap' | 'replace' | 'move' | 'remove'
export interface DashboardPlanEntry extends Position {
  readonly id: string
  readonly operation: DashboardPlanOperation
  readonly target: DashboardPlanTarget
  readonly component?: ComponentType<{
    readonly context: DashboardInjectionContext
    readonly children?: ReactNode
  }>
  readonly to?: DashboardPlanTarget
  readonly models?: readonly string[]
  readonly views?: readonly string[]
  readonly fields?: readonly string[]
}

/** Contributions are supplied by trusted Dashboard application code. */
export interface DashboardExtension {
  readonly plan?: readonly DashboardPlanEntry[]
  readonly slots?: DashboardSlots
  readonly ownsSlots?: readonly string[]
  readonly dependencies?: readonly string[]
  readonly id: string
  /** Gate a browser contribution on the matching server module ID. */
  readonly module?: string
  readonly pages?: readonly (DashboardPage & { readonly administratorOnly?: boolean })[]
  readonly views?: DashboardViews
  readonly modelContributions?: Partial<DashboardModelContributions>
  readonly modelViews?: Readonly<Record<string, DashboardViews>>
  readonly provider?: ComponentType<{ children: ReactNode }>
  readonly actions?: readonly DashboardAction[]
  readonly routes?: readonly DashboardExtensionRoute[]
  readonly inspector?: DashboardInspectorExtension
  readonly columns?: readonly DashboardColumnRenderer[]
  readonly fields?: readonly CustomFieldEditor[]
  readonly formLayouts?: readonly DashboardFormLayoutExtension[]
  readonly homeWidgets?: readonly DashboardHomeWidget[]
  readonly widgets?: readonly DashboardWidget<any>[]
}

export interface DashboardColumnRenderer {
  readonly model: string
  readonly field: string
  readonly component: ComponentType<{ readonly model: string; readonly field: string; readonly value: unknown; readonly documentId: string }>
}

/** Trusted application UI rendered in a configured form layout slot. */
export interface DashboardFormLayoutExtension {
  readonly id: string
  readonly component: ComponentType<{ readonly props?: import('aonida/models/types').JsonValue }>
}

export const DashboardExtensionsContext = createContext<readonly DashboardExtension[]>([])

export const useDashboardExtensions = () => useContext(DashboardExtensionsContext)

const segment = /^[a-z][a-zA-Z0-9-]{0,62}$/
const zoneName = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
const selectionKeys: ReadonlySet<string> = new Set<CommandBarShortcut>(['B', 'D', 'R', 'Escape'])

export function registerDashboardExtensions(input: readonly DashboardExtension[], overrides: SlotOverrides = {}): readonly DashboardExtension[] {
  const extensions = input.map(extension => normalizeSlots(extension, overrides))
  const ids = new Set<string>()
  const shortcuts = new Set<string>()
  const fields = new Set<string>()
  const widgets = new Set<string>()
  const modelContributions = new Set<string>()
  const views = new Set<string>()
  const pagePaths = new Set<string>()
  const pageIds = new Set<string>()
  const columns = new Set<string>()
  for (const extension of extensions) {
    if (!segment.test(extension.id) || ids.has(extension.id)) throw new Error(`Invalid or duplicate Dashboard extension: ${extension.id}`)
    ids.add(extension.id)
    if (extension.slots && extension.module && extension.module !== extension.id) throw new Error(`Invalid slot owner: ${extension.id}`)
    for (const zone of extension.ownsSlots ?? []) {
      if (!zone.startsWith(`module.${extension.id}.`) || !zoneName.test(zone)) throw new Error(`Invalid slot ownership: ${zone}`)
    }
    for (const owner of Object.keys(extension.modelContributions ?? {})) {
      if (modelContributions.has(owner)) throw new Error(`Duplicate Dashboard model contribution: ${owner}`)
      modelContributions.add(owner)
    }
    for (const [model, entries] of [['', extension.views], ...Object.entries(extension.modelViews ?? {})] as const) {
      for (const [view, component] of Object.entries(entries ?? {})) {
        const key = JSON.stringify([model, view])
        if (!component || views.has(key)) throw new Error(`Invalid or duplicate Dashboard view: ${model || 'default'}.${view}`)
        views.add(key)
      }
    }
    for (const page of extension.pages ?? []) {
      if (pageIds.has(page.id) || pagePaths.has(page.path)) throw new Error(`Duplicate Dashboard page: ${page.id} at ${page.path}`)
      pageIds.add(page.id)
      pagePaths.add(page.path)
    }
    for (const entries of [extension.actions ?? [], extension.routes ?? []]) {
      const entryIds = new Set<string>()
      for (const entry of entries) {
        if (!segment.test(entry.id) || entryIds.has(entry.id) || typeof entry.label !== 'string' || !entry.label.startsWith(`modules.${extension.id}.`)) {
          throw new Error(`Invalid or duplicate contribution: ${extension.id}.${entry.id}`)
        }
        entryIds.add(entry.id)
      }
    }
    const widgetIds = new Set<string>()
    for (const widget of extension.homeWidgets ?? []) {
      if (!segment.test(widget.id) || widgetIds.has(widget.id) || !widget.component || typeof widget.label !== 'string' || !widget.label.startsWith(`modules.${extension.id}.`)) {
        throw new Error(`Invalid or duplicate Dashboard Home widget: ${extension.id}.${widget.id}`)
      }
      widgetIds.add(widget.id)
    }
    for (const widget of extension.widgets ?? []) {
      const id = `${extension.id}.${widget.id}`
      if (!/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(widget.id) || widgets.has(id) || !zoneName.test(widget.zone) || !widget.component ||
        widget.order !== undefined && !Number.isFinite(widget.order) ||
        widget.available !== undefined && typeof widget.available !== 'function') {
        throw new Error(`Invalid or duplicate Dashboard widget: ${id}`)
      }
      if (widget.zone.startsWith('module.')) {
        const owner = widget.zone.split('.')[1]
        if (!owner || !extensions.find(item => item.id === owner)?.ownsSlots?.includes(widget.zone) ||
          owner !== extension.id && !extension.dependencies?.includes(owner)) throw new Error(`Undeclared slot dependency: ${id} -> ${widget.zone}`)
      }
      widgets.add(id)
    }
    for (const route of extension.routes ?? []) {
      if (!route.component || route.available !== undefined && typeof route.available !== 'function') {
        throw new Error(`Invalid Dashboard route: ${extension.id}.${route.id}`)
      }
    }
    for (const action of extension.actions ?? []) {
      if (typeof action.run !== 'function' || action.available !== undefined && typeof action.available !== 'function') throw new Error(`Invalid Dashboard action handler: ${extension.id}.${action.id}`)
      if (!action.shortcut) continue
      if (action.requires === 'write' || !/^Mod\+Shift\+[A-Z]$/.test(action.shortcut) || shortcuts.has(action.shortcut) || selectionKeys.has(action.shortcut.slice(-1))) {
        throw new Error(`Invalid or duplicate Dashboard shortcut: ${action.shortcut}`)
      }
      shortcuts.add(action.shortcut)
    }
    for (const column of extension.columns ?? []) {
      const key = JSON.stringify([column.model, column.field])
      if (columns.has(key) || !column.component) throw new Error(`Invalid or duplicate Dashboard column: ${column.model}.${column.field}`)
      columns.add(key)
    }
    for (const field of extension.fields ?? []) {
      if (!/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(field.type) || fields.has(field.type) || !field.component) {
        throw new Error(`Invalid or duplicate Dashboard field renderer: ${field.type}`)
      }
      fields.add(field.type)
    }
    const layoutIds = new Set<string>()
    for (const slot of extension.formLayouts ?? []) {
      if (!segment.test(slot.id) || layoutIds.has(slot.id) || !slot.component) throw new Error(`Invalid or duplicate Dashboard form layout: ${extension.id}.${slot.id}`)
      layoutIds.add(slot.id)
    }
    if (extension.inspector && (extension.inspector.id !== extension.id || typeof extension.inspector.inspect !== 'function')) throw new Error(`Invalid inspector namespace: ${extension.id}`)
  }
  slotRegistry(extensions, overrides)
  compileDashboardPlan(extensions)
  return extensions
}

export function DashboardExtension<const Extension extends DashboardExtension>(extension: Extension): Extension {
  return extension
}

export function Widget<const Zone extends DashboardInjectionZoneName>(
  widget: DashboardWidget<DashboardInjectionContextFor<Zone>> & { readonly zone: Zone },
): DashboardWidget<DashboardInjectionContextFor<Zone>> & { readonly zone: Zone } {
  return widget
}

export function InjectionZoneName<const Name extends string>(name: Name): Name {
  return name
}

export function isActionAvailable(action: Pick<DashboardAction, 'contexts' | 'requires' | 'available'>, context: DashboardActionContext): boolean {
  return (action.contexts?.includes(context.surface) ?? true) && (action.requires !== 'write' || context.canWrite) && (action.available?.(context) ?? true)
}

export interface CommandEntry {
  readonly id: string
  readonly label: string
  readonly detail?: string | undefined
  readonly icon?: DashboardActionIcon | undefined
  readonly shortcut?: DashboardShortcut | undefined
  readonly commandBarShortcut?: CommandBarShortcut | undefined
  readonly destructive?: boolean | undefined
  readonly contexts?: readonly DashboardActionSurface[] | undefined
  readonly disabled?: boolean | undefined
  readonly run: () => void
}

export type PaletteMode = 'commands' | 'shortcuts'
