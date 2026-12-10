import { createContext } from 'react'
import type { ComponentType } from 'react'
import { icons as dashboardIcons } from '../../components/icons.js'
import type { CustomFieldEditor } from './custom-fields.js'
import type { DashboardSettingsPlacement } from '../navigation/dashboard-navigation.js'
import type { DashboardMessageKey } from '../../i18n/types.js'
import type { DashboardInspectorExtension } from './inspector-extensions.js'
import type { DashboardModel } from '@aonida/runtime/dashboard-contract'

export type DashboardActionSurface = 'dashboard' | 'collection' | 'document'

export interface DashboardActionContext {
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

/** Contributions are supplied by trusted Dashboard application code. */
export interface DashboardExtension {
  readonly id: string
  readonly actions?: readonly DashboardAction[]
  readonly routes?: readonly DashboardExtensionRoute[]
  readonly inspector?: DashboardInspectorExtension
  readonly fields?: readonly CustomFieldEditor[]
  readonly formLayouts?: readonly DashboardFormLayoutExtension[]
  readonly homeWidgets?: readonly DashboardHomeWidget[]
}

/** Trusted application UI rendered in a configured form layout slot. */
export interface DashboardFormLayoutExtension {
  readonly id: string
  readonly component: ComponentType<{ readonly props?: import('@aonida/runtime/browser').JsonValue }>
}

export const DashboardExtensionsContext = createContext<readonly DashboardExtension[]>([])

const segment = /^[a-z][a-z0-9-]{0,62}$/
const selectionKeys: ReadonlySet<string> = new Set<CommandBarShortcut>(['B', 'D', 'R', 'Escape'])

export function registerDashboardExtensions(extensions: readonly DashboardExtension[]): readonly DashboardExtension[] {
  const ids = new Set<string>()
  const shortcuts = new Set<string>()
  const fields = new Set<string>()
  for (const extension of extensions) {
    if (!segment.test(extension.id) || ids.has(extension.id)) throw new Error(`Invalid or duplicate Dashboard extension: ${extension.id}`)
    ids.add(extension.id)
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
  return extensions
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
