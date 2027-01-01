import { filterGroups, parseFilterExpression } from 'aonida/contracts/dashboard'
import { collectionFieldRenames, renameCollectionSort, renameFieldKeys } from '../workspace/collection-field-renames.js'
import { modelInPerspective } from '../workspace/workspace-access.js'
import { useTranslation } from 'react-i18next'
import { localizeDashboardSchema } from '../i18n/schema.js'
import { createContext, useCallback, useContext } from 'react'
import { QueryClient, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TranslationFilter } from '@aonida/modules/browser'
import { DashboardClient } from './client.js'
import { allLocaleOption, defaultModelLocale, resolveLocaleScope } from '../workspace/locale-scope.js'
import type { MediaViewState } from './media-state.js'
import { mediaCatalogOptions, mediaQueryKey, mediaRetirementKey, mediaUsageKey } from './media-state.js'
import type { DashboardBootstrap, DashboardModel, FilterExpression } from 'aonida/contracts/dashboard'

export type SearchState = {
  tags?: import('aonida/contracts/dashboard').TagFilter | undefined
  view?: 'tree' | undefined
  parent?: string | undefined
  publication?: 'draft' | 'published' | 'modified' | undefined
  savedView?: string | undefined
  translation?: TranslationFilter | undefined
  locale?: string | undefined
  stage?: 'draft' | 'published' | undefined
  page?: number | undefined
  q?: string | undefined
  sort?: string | undefined
  filters?: Readonly<Record<string, string>> | undefined
  filterExpression?: FilterExpression | undefined
}
export type CollectionNavigation = { model: string; search: SearchState; originIndex?: number; originPage: number; anchor?: string | undefined }
export type DashboardRouteContext = { changingPage(path: string): boolean; client: DashboardClient; queryClient: QueryClient; consumeHistoryLocale(key: string | undefined): string | undefined }

export const DashboardClientContext = createContext(new DashboardClient())
export function useDashboardClient() { return useContext(DashboardClientContext) }

export function createDashboardQueryClient() {
  return new QueryClient({ defaultOptions: { queries: {
    retry: (count, error) => count < 1 && (!(error instanceof Error) || !('status' in error) || ![400, 401, 403, 404, 409, 412, 422].includes(Number(error.status))),
  } } })
}

export function dashboardAccessScope(data: DashboardBootstrap) {
  return JSON.stringify([data.sessionRow, data.accessScope, data.workspaceIdentity, data.administrator,
    [...(data.permissions ?? [])].sort(), data.dashboardModules])
}

export function retireDashboardQueries(client: QueryClient) {
  // Clear synchronously. A late mutation callback can only reach the retired client.
  client.clear()
}

export const bootstrapKey = ['dashboard', 'bootstrap'] as const
export const editorialFeedKey = ['dashboard', 'editorial-feed'] as const

export async function refreshEditorialFeed(queryClient: QueryClient) {
  await queryClient.cancelQueries({ queryKey: editorialFeedKey })
  await queryClient.invalidateQueries({ queryKey: editorialFeedKey })
}
export function bootstrapOptions(client: DashboardClient) {
  return queryOptions({
    queryKey: bootstrapKey,
    queryFn: ({ signal }) => client.getBootstrap(signal),
    staleTime: 300_000,
  })
}

export function useBootstrap(enabled = true) {
  const { t, i18n } = useTranslation('dashboard')
  const language = i18n.language ?? 'en'
  const label = t('editor.fields.identifier')
  const description = t('editor.fields.identifierDescription')
  const select = useCallback((data: DashboardBootstrap) => localizeDashboardSchema(data, language, { label, description }), [language, label, description])
  return useQuery({ ...bootstrapOptions(useDashboardClient()), select, enabled })
}

export function collectionOptions(client: DashboardClient, id: string, search: SearchState, locale: string | undefined, allLocales: boolean, translation: TranslationFilter | undefined, limit = 20) {
  const stage = search.stage ?? 'draft'
  return queryOptions({
    queryKey: ['dashboard', 'collection', id, locale, stage, search.page ?? 1, search.q ?? '', search.sort ?? '-updatedAt', search.filters ?? {}, allLocales, translation, modelPublication(search), search.filterExpression ?? [], ...(search.tags ? [search.tags] : []), ...(limit === 20 ? [] : [{ limit }])] as const,
      queryFn: ({ signal }) => client.listDocuments(id, { locale, stage, pagination: { mode: 'page', page: search.page ?? 1, limit, total: true },
      ...(search.tags ? { tags:search.tags } : {}), search: search.q, publication: modelPublication(search), sort: search.sort ?? '-updatedAt', filters: search.filters, filterExpression: search.filterExpression, allLocales,
      ...(translation ? { translation } : {}) }, signal),
    staleTime: 20_000,
    retryOnMount: false, // The route may already have awaited a failed cold read.
  })
}

export type FilterPerspective = {
  publicationAvailable: boolean
  translationAvailable: boolean
  publicationTranslationAvailable: boolean
}

export function perspectiveFilterExpression(expression: FilterExpression | undefined, availability: FilterPerspective): FilterExpression | undefined {
  const parsed = parseFilterExpression(expression)
  if (!parsed) return
  const groups = filterGroups(parsed).map(group => group.filter(condition => {
    if (condition.field === '$publication') return availability.publicationAvailable
    if (condition.field === '$translation') return availability.translationAvailable &&
      (availability.publicationTranslationAvailable || condition.value === 'missing' || condition.value === 'exists')
    return true
  })).filter(group => group.length)
  return groups.flatMap((group, index) => group.map(({ join, ...condition }, position) =>
    index && position === 0 ? { ...condition, join: 'or' as const } : condition))
}

export function collectionFilterPerspective(model: DashboardModel | undefined, stage: SearchState['stage']): FilterPerspective {
  return {
    publicationAvailable: Boolean(model?.publishing && stage !== 'published'),
    translationAvailable: Boolean(model && model.localization !== 'none'),
    publicationTranslationAvailable: Boolean(model?.publishing),
  }
}

function modelPublication(search: SearchState) { return search.stage === 'published' ? undefined : search.publication }

export function collectionTranslation(model: DashboardModel | undefined, translation: TranslationFilter | undefined) {
  return model?.localization !== 'none' && (model?.publishing || translation === 'missing' || translation === 'exists') ? translation : undefined
}

export function documentKey(model: string | undefined, id: string | undefined, locale: string | undefined, stage: 'draft' | 'published', allLocales: boolean, singleton: boolean) {
  const representation = [locale, stage, ...(allLocales ? ['all'] : [])] as const
  return singleton
    ? ['dashboard', 'singleton', model, ...representation] as const
    : ['dashboard', 'document', model, id, ...representation] as const
}

export function documentOptions(client: DashboardClient, model: string, id: string | undefined, locale: string | undefined, stage: 'draft' | 'published', allLocales: boolean) {
  return queryOptions({
    queryKey: documentKey(model, id, locale, stage, allLocales, id === undefined),
    queryFn: ({ signal }) => id === undefined ? client.getSingleton(model, locale, signal, stage, allLocales)
      : client.getDocument(model, id, locale, signal, stage, allLocales),
    staleTime: 20_000,
    retryOnMount: false, // The route may already have awaited a failed cold read.
  })
}

function withBootstrap(context: DashboardRouteContext, load: (bootstrap: DashboardBootstrap) => void | Promise<void>) {
  const { client, queryClient } = context
  const cached = queryClient.getQueryData<DashboardBootstrap>(bootstrapKey)
  if (cached) return load(cached)
  else void queryClient.ensureQueryData(bootstrapOptions(client)).then(load, () => {
    // Bootstrap failures are displayed by the shell's query observer.
  })
}

function prefetchModel(context: DashboardRouteContext, modelId: string, search: SearchState, prefetch: (model: DashboardModel, locale: string | undefined, allLocales: boolean, bootstrap: DashboardBootstrap) => void | Promise<void>) {
  return withBootstrap(context, bootstrap => {
    const model = bootstrap.models.find(item => item.id === modelId)
    if (!model || !modelInPerspective(model, search.stage ?? 'draft')) return
    const scope = resolveLocaleScope(bootstrap, model, search.locale)
    if (model.localization !== 'none' && !scope.activeLocale) return
    return prefetch(model, scope.activeLocale, model.localization !== 'none' && scope.selection === allLocaleOption, bootstrap)
  })
}

export function prefetchMedia(context: DashboardRouteContext, state: MediaViewState) {
  return withBootstrap(context, bootstrap => {
    const models = bootstrap.models.filter(model => model.upload).map(model => model.id)
    const { options } = mediaCatalogOptions(context.client, state, models)
    if (!options.enabled) return
    const pending = context.queryClient.prefetchQuery(options)
    if (context.queryClient.getQueryData(options.queryKey) === undefined) return pending
  })
}

export function prefetchCollection(context: DashboardRouteContext, id: string, search: SearchState, staying: boolean) {
  return prefetchModel(context, id, search, (model, locale, allLocales, bootstrap) => {
    if (model.singleton) return
    const renames = collectionFieldRenames(model.fields)
    const options = collectionOptions(context.client, id, { ...search, sort: renameCollectionSort(search.sort, renames),
      filters: search.filters ? renameFieldKeys(search.filters, renames) : undefined,
      filterExpression: perspectiveFilterExpression(search.filterExpression?.map(condition => ({ ...condition, field: renames.get(condition.field) ?? condition.field })),
        collectionFilterPerspective(model, search.stage)),
      publication: model.publishing ? search.publication : undefined },
      allLocales ? defaultModelLocale(bootstrap, model) : locale, allLocales, collectionTranslation(model, search.translation))
    // Opening the child create route leaves the observed list in place.
    if (staying && context.queryClient.getQueryData(options.queryKey)) return
    const pending = context.queryClient.prefetchQuery(options)
    if (context.queryClient.getQueryData(options.queryKey) === undefined) return pending
  })
}

export function prefetchDocument(context: DashboardRouteContext, modelId: string, id: string | undefined, search: SearchState) {
  return prefetchModel(context, modelId, search, (model, locale, allLocales) => {
    if (Boolean(model.singleton) !== (id === undefined)) return
    const options = documentOptions(context.client, modelId, id, locale, search.stage ?? 'draft', allLocales)
    const pending = context.queryClient.prefetchQuery(options)
    if (context.queryClient.getQueryData(options.queryKey) === undefined) return pending
  })
}

export function refreshMediaQueries(queryClient: QueryClient, assetChanged = false) {
  void queryClient.invalidateQueries({ queryKey: mediaUsageKey, refetchType: 'active' })
  void queryClient.invalidateQueries({ queryKey: mediaRetirementKey, refetchType: 'active' })
  if (assetChanged) void queryClient.invalidateQueries({ queryKey: mediaQueryKey })
}

export function refreshWorkspaceSearch(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'global-search'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'search-references'] }),
  ])
}

/** Invalidate affected views without replacing the open form or its optimistic version. */
export function useInvalidateDocument() {
  const queries = useQueryClient()
  return useCallback((model: string, id: string) => Promise.all([
    queries.invalidateQueries({ queryKey: ['dashboard', 'document', model, id], refetchType: 'none' }),
    queries.invalidateQueries({ queryKey: ['dashboard', 'collection', model] }),
  ]), [queries])
}
