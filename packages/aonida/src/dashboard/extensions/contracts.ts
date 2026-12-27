import type { ComponentType, ReactNode, AriaAttributes } from 'react'
import type { DashboardInjectionContext } from './dashboard-actions.js'
import type { Position } from './slots.js'

export const dashboardCatalog = {
  version: 1,
  zones: {
    'sidebar.start': 'sidebar',
    'page.title.before': 'inline', 'page.title.after': 'inline',
    'page.main': 'panel', 'page.aside': 'panel',
    'page.actions': 'actions', 'page.toolbar.start': 'actions', 'page.toolbar.center': 'actions', 'page.toolbar.end': 'actions',
    'field.actions': 'field', 'field.control.before': 'field', 'field.control.after': 'field',
  },
  targets: {
    'page.title': { owner: 'page', configurable: ['label'] },
    'field.control': { owner: 'field', configurable: [] },
    'content.status': { owner: 'content', parentZone: 'page.title.after', configurable: [] },
    'content.publish': { owner: 'content', parentZone: 'page.actions', configurable: ['label'] },
  },
} as const
export type BuiltinZone = keyof typeof dashboardCatalog.zones
export type PartName = keyof typeof dashboardCatalog.targets
type Target = PartName | `${string}.${string}`
export const selectors = {
  pages: 'page', models: 'model', views: 'view', fields: 'field', fieldTypes: 'fieldType',
  columns: 'column', actions: 'action', locales: 'locale', instances: 'instance', surfaces: 'surface',
} as const
export type Scope = { readonly [K in keyof typeof selectors]?: readonly string[] }
export type PartProps = {
  context: DashboardInjectionContext
  Default: ComponentType
  label?: string
}
export type ControlProps = PartProps & {
  field: { value: unknown; setValue(value: unknown): void; disabled: boolean; readOnly: boolean; onBlur(): void }
  controlProps: AriaAttributes & { id: string; ref(element: HTMLElement | null): void }
}
export type PublishProps = PartProps & { command: { disabled: boolean; run(): void } }
export type WrapProps<T extends Target = Target> = PartProps & { children: ReactNode; target: T }
type Visibility = { when?: (context: DashboardInjectionContext) => boolean }
type Operations = {
  zone: Position & Visibility & { zone: BuiltinZone; component: ComponentType<{ context: DashboardInjectionContext }>; optional?: boolean; permission?: string }
  replace: { replace: 'field.control'; component: ComponentType<ControlProps> }
    | { replace: 'content.publish'; component: ComponentType<PublishProps> }
    | { replace: Target; component: ComponentType<PartProps> }
  configure: { configure: 'content.publish' | 'page.title'; props: { label: string } }
  wrap: Position & { wrap: Target; component: ComponentType<WrapProps> }
  remove: Visibility & { remove: Target }
  move: Position & { move: Target; to?: BuiltinZone }
}
export type ExtensionRule = Scope & { name: string; id?: never } & {
  [K in keyof Operations]: Operations[K] & { [P in Exclude<keyof Operations, K>]?: never }
}[keyof Operations]
export type Resolution = Scope & { target: Target; operation: 'replace' | 'move' | 'configure'; use: string }
