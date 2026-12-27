import { createContext, useContext } from 'react'
import type { ComponentType, ReactNode, RefObject } from 'react'
import type { DashboardAuthRequiredError } from 'aonida/contracts/dashboard'
import type { RichTextFeatureDefinition } from 'aonida/models/types'
import type { DashboardClient } from '../api/client.js'
import { DashboardExtensionsContext } from './dashboard-actions.js'

export interface DashboardQuerySession {
  readonly scope: string
  dispose(): void
}

export interface DashboardQueryPlaygroundProps {
  readonly scope: string
  readonly holder: RefObject<DashboardQuerySession | undefined>
  readonly client: DashboardClient
  onClose(): void
  restoreFocus(event: Event): void
}

export interface DashboardEditorialHomeProps {
  readonly bootstrap: import('aonida/contracts/dashboard').DashboardBootstrap
  readonly preferences: DashboardHomePreferences
  readonly destinations: ReadonlyMap<string, import('../workspace/dashboard-productivity.js').WorkspaceNavigationEntry>
  readonly stage: 'draft' | 'published'
  readonly locale?: string | undefined
  onCreate(model: string): void
  onSavedView(model: string, search: import('../api/dashboard-queries.js').SearchState): void
  onEditorialEntry(entry: import('@aonida/modules/browser').EditorialFeedEntry, singleton: boolean, mode: import('@aonida/modules/browser').EditorialFeedMode): void
}

export interface DashboardHomePreferences {
  readonly favorites: readonly import('../workspace/dashboard-productivity.js').WorkspacePreferenceEntry[]
  readonly recents: readonly import('../workspace/dashboard-productivity.js').WorkspacePreferenceEntry[]
  readonly favoriteStatus: 'loading' | 'ready' | 'unavailable'
  readonly recentStatus: 'loading' | 'ready' | 'unavailable'
  readonly editorialTab: import('../workspace/workspace-preferences.js').EditorialTab | undefined
  setEditorialTab(tab: import('../workspace/workspace-preferences.js').EditorialTab): void
}
export interface DashboardViewProps {
  CollectionRoute: {}
  SingletonRoute: {}
  CreateRoute: {}
  DocumentRoute: {}
  OrganizeRoute: {}
  ContentHealthRoute: {}
  TrashRoute: {}
  MediaLibraryRoute: {}
  MediaDetailRoute: {}
  NotificationBell: {}
  LocalesSettings: {}
  LocalePreview: {}
  Shell: { children: ReactNode; documentLanguage: boolean }
  AuthenticationFlow: { required: DashboardAuthRequiredError }
  EditorialHome: DashboardEditorialHomeProps
  UIPlayground: { client: DashboardClient; headerPattern: ReactNode; workspaceIdentity: string }
  QueryPlayground: DashboardQueryPlaygroundProps
}

export type DashboardViews = { readonly [Name in keyof DashboardViewProps]?: ComponentType<DashboardViewProps[Name]> }

export const DashboardPresentation = createContext<{
  readonly richTextFeatures: readonly RichTextFeatureDefinition[]
  readonly richTextFeatureLoader?: (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined
}>({ richTextFeatures: [] })

export function useDashboardView<Name extends keyof DashboardViewProps>(name: Name, model?: string): ComponentType<DashboardViewProps[Name]> | undefined {
  const extensions = useContext(DashboardExtensionsContext)
  const replacement = extensions.find(extension => model && extension.modelViews?.[model]?.[name])
  const view = replacement && model ? replacement.modelViews?.[model]?.[name]
    : extensions.find(extension => extension.views?.[name])?.views?.[name]
  return view as ComponentType<DashboardViewProps[Name]> | undefined
}

export function DashboardView<Name extends keyof DashboardViewProps>(
  { name, model, ...props }: { name: Name; model?: string | undefined } & DashboardViewProps[Name],
) {
  const View = useDashboardView(name, model) as ComponentType<DashboardViewProps[Name]> | undefined
  return View ? <View {...props as unknown as DashboardViewProps[Name]} /> : null
}

export function DashboardExtensionProviders({ children }: { children: ReactNode }) {
  const extensions = useContext(DashboardExtensionsContext)
  return extensions.reduceRight<ReactNode>((content, { provider: Provider }) =>
    Provider ? <Provider>{content}</Provider> : content, children)
}

export function useRichTextFeatures() { return useContext(DashboardPresentation).richTextFeatures }
export function useRichTextFeatureLoader() { return useContext(DashboardPresentation).richTextFeatureLoader }
