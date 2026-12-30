import { infiniteQueryOptions, mutationOptions, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { DashboardClient } from './client.js'
import { collectionOptions, documentOptions, useDashboardClient } from './dashboard-queries.js'

export { auth } from '../../../../modules/auth/dashboard/facade.js'
export { media } from '../../../../modules/media/dashboard/facade.js'

type Find = { model: string } & Parameters<DashboardClient['listDocuments']>[1]
type ById = { model: string; id: string; locale?: string; stage?: 'draft' | 'published'; allLocales?: boolean }

// Keep the tagged key behind its public type so declaration emit does not
// expand TanStack's unique symbols into unbound computed property names.
type FindResult = Awaited<ReturnType<DashboardClient['listDocuments']>>
type FindKey = ReturnType<typeof collectionOptions>['queryKey']
  | readonly ['dashboard', 'collection', string, 'facade', Omit<Find, 'model'>]
type FindOptions = ReturnType<typeof queryOptions<FindResult, Error, FindResult, FindKey>>

function find(client: DashboardClient, { model, ...params }: Find): FindOptions {
  const { pagination, sort, search: q, locale, stage, filters, translation, allLocales, filterExpression, tags, publication, view } = params
  const page = typeof pagination === 'object' && pagination.mode !== 'cursor' ? pagination : undefined
  const standard = !view && !publication && (pagination === undefined ||
    page && (page.limit ?? 20) === 20 && page.total === true)
  const shared = standard ? collectionOptions(client, model, {
    ...(sort && { sort }), ...(q && { q }), ...(stage && { stage }),
    ...(page && { page: page.page }), ...(filters && { filters }),
    ...(filterExpression && { filterExpression }), ...(tags && { tags }),
  }, locale, allLocales ?? false, translation) : undefined
  return queryOptions({
    queryKey: shared?.queryKey ?? ['dashboard', 'collection', model, 'facade', params] as const,
    queryFn: ({ signal }) => client.listDocuments(model, shared ? {
      ...params, stage: stage ?? 'draft', sort: sort ?? '-updatedAt',
      pagination: { mode: 'page', page: page?.page ?? 1, limit: 20, total: true },
    } : params, signal),
    staleTime: 20_000,
  })
}
function findById(client: DashboardClient, input: ById) {
  return documentOptions(client, input.model, input.id, input.locale, input.stage ?? 'draft', input.allLocales ?? false)
}

export const api = Object.freeze({
  find: { queryOptions: find },
  findById: { queryOptions: findById },
  useFind(input: Find) { return useQuery(find(useDashboardClient(), input)) },
  useFindById(input: ById) { return useQuery(findById(useDashboardClient(), input)) },
})

interface OperationField {
  readonly name: string
  readonly type: string
  readonly required: boolean
  readonly choices?: readonly string[]
  readonly fields?: readonly OperationField[]
  readonly format?: 'date'
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly minLength?: number
  readonly maxLength?: number
}

interface Metadata {
  readonly name: string
  readonly fields: readonly OperationField[]
}

export function bindQuery<Input, Output>(metadata: Metadata) {
  const options = (client: DashboardClient, input: Input) => queryOptions({
    queryKey: ['dashboard', 'operation', metadata.name, input] as const,
    queryFn: ({ signal }) => client.execute(metadata.name, input, { signal }) as Promise<Output>,
    staleTime: 20_000,
  })
  return Object.freeze({
    ...metadata, kind: 'query' as const, queryOptions: options,
    use(input: Input) { return useQuery(options(useDashboardClient(), input)) },
  })
}

type Page = { pagination: { nav?: { pages?: { next?: unknown }; cursors?: { next?: unknown } } } }
export function bindPages<Input extends { pagination?: object }, Output extends Page>(metadata: Metadata & { pagination: 'page' | 'cursor' }) {
  const cursor = metadata.pagination === 'cursor'
  return Object.freeze({
    ...bindQuery<Input, Output>(metadata), pagination: metadata.pagination,
    infiniteQueryOptions(client: DashboardClient, input: Input) {
      return infiniteQueryOptions({
        queryKey: ['dashboard', 'operation', metadata.name, 'infinite', input] as const,
        initialPageParam: input.pagination ?? {},
        queryFn: ({ pageParam, signal }) =>
          client.execute(metadata.name, { ...input, pagination: pageParam }, { signal }) as Promise<Output>,
        getNextPageParam(last) {
          const { pages, cursors } = last.pagination.nav ?? {}
          if (!cursor) {
            const next = pages?.next
            if (typeof next === 'number' && Number.isSafeInteger(next) && next > 0) return { ...input.pagination, page: next }
            return
          }
          const next = cursors?.next
          if (typeof next !== 'string' || !next) return
          const { before: _, ...pagination } = input.pagination as { before?: string } ?? {}
          return { ...pagination, mode: 'cursor', after: next }
        },
        maxPages: 5,
      })
    },
  })
}

export function bindMutation<Input, Output>(metadata: Metadata & {
  idempotent: boolean
  unsupportedRequired?: readonly { path: string; segments?: readonly string[]; optionalParents: readonly string[] }[]
}) {
  const options = (client: DashboardClient, queries: QueryClient, idempotencyKey?: string) => mutationOptions({
    mutationKey: ['dashboard', 'operation', metadata.name] as const,
    retry: false,
    mutationFn: (input: Input) => client.execute(metadata.name, input, {
      ...(metadata.idempotent && { idempotencyKey: idempotencyKey ?? crypto.randomUUID() }),
      onChanges({ models, overflow }) {
        void queries.invalidateQueries({ predicate({ queryKey: [root, resource, model] }) {
          if (root !== 'dashboard') return false
          if (resource === 'media' && model && typeof model === 'object' && 'model' in model && Array.isArray(model.model))
            return overflow || model.model.some(id => models.includes(id))
          return (resource === 'collection' || resource === 'document' || resource === 'singleton') &&
            (overflow || typeof model === 'string' && models.includes(model))
        } })
      },
    }) as Promise<Output>,
  })
  return Object.freeze({
    ...metadata, kind: 'mutation' as const, mutationOptions: options,
    use(idempotencyKey?: string) { return useMutation(options(useDashboardClient(), useQueryClient(), idempotencyKey)) },
  })
}
