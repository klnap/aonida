import { prependFilterConditions } from '@aonida/backend/dashboard-contract'
import type { FilterCondition, FilterExpression } from '@aonida/backend/dashboard-contract'
import { queryOptions } from '@tanstack/react-query'
import type { DashboardClient } from './client.js'
import { mediaKinds, mediaSorts, parseMediaFilterExpression } from '@aonida/backend/browser'
import type { MediaIdentity, MediaKind, MediaSort } from '@aonida/backend/browser'

export const mediaQueryKey = ['dashboard', 'media'] as const
export const mediaUsageKey = ['dashboard', 'media-usage'] as const

export interface MediaViewState {
  readonly filterExpression?: FilterExpression
  readonly collection?: string
  readonly kind?: MediaKind
  readonly q?: string
  readonly sort?: MediaSort
  readonly page?: number
  readonly view?: 'justified' | 'grid' | 'list'
  readonly from?: string
  readonly to?: string
  readonly minBytes?: number
  readonly maxBytes?: number
}
export const mediaPageSize = 24

export function invalidMediaFilterRange({ from, to, minBytes, maxBytes }: Record<string, unknown> | MediaViewState): boolean {
  return typeof from === 'string' && typeof to === 'string' && from > to ||
    typeof minBytes === 'number' && typeof maxBytes === 'number' && minBytes > maxBytes
}

export function mediaViewExpression(state: MediaViewState, collection: string | undefined, kind: string | undefined): FilterExpression {
  const fixed: FilterCondition[] = []
  if (collection) fixed.push({ field: 'collection', operator: 'eq', value: collection })
  if (kind) fixed.push({ field: 'kind', operator: 'eq', value: kind })
  if (state.from) fixed.push({ field: 'createdAt', operator: 'gte', value: state.from })
  if (state.to) fixed.push({ field: 'createdAt', operator: 'lte', value: state.to })
  if (state.minBytes !== undefined) fixed.push({ field: 'size', operator: 'gte', value: String(state.minBytes) })
  if (state.maxBytes !== undefined) fixed.push({ field: 'size', operator: 'lte', value: String(state.maxBytes) })
  return prependFilterConditions(fixed, state.filterExpression ?? [])
}

export function mediaCatalogOptions(client: DashboardClient, state: MediaViewState, models: readonly string[], allowedKinds?: readonly MediaKind[]) {
  const collection = state.collection && models.includes(state.collection) ? state.collection : undefined
  const kind = state.kind && (!allowedKinds || allowedKinds.includes(state.kind)) ? state.kind : undefined
  const { from, to, minBytes, maxBytes } = state
  const invalidRange = invalidMediaFilterRange(state)
  const input = {
    models: collection ? [collection] : models,
    ...(state.filterExpression?.length ? { filterExpression: state.filterExpression } : {}),
    ...(kind ? { kinds: [kind] } : allowedKinds ? { kinds: allowedKinds } : {}),
    page: state.page ?? 1, limit: mediaPageSize,
    ...(state.sort ? { sort: state.sort } : {}), ...(state.q ? { search: state.q } : {}),
    ...(from ? { from: new Date(from).toISOString() } : {}),
    ...(to ? { to: new Date(Date.parse(to) + 86_400_000).toISOString() } : {}),
    ...(minBytes !== undefined ? { minBytes } : {}), ...(maxBytes !== undefined ? { maxBytes } : {}),
  }
  return { invalidRange, options: queryOptions({
    queryKey: [...mediaQueryKey, input] as const,
    queryFn: ({ signal }) => client.mediaCatalog(input, signal),
    staleTime: 20_000,
    enabled: !invalidRange && models.length > 0,
  }) }
}
export function normalizeMediaView(raw: Record<string, unknown>): MediaViewState {
  const page = boundedInteger(raw.page, 1, 10000)
  const minBytes = boundedInteger(raw.minBytes, 0)
  const maxBytes = boundedInteger(raw.maxBytes, 0)
  const from = day(raw.from), to = day(raw.to)
  const filterExpression = parseMediaFilterExpression(raw.filterExpression)
  return {
    ...(filterExpression?.length ? { filterExpression } : {}),
    ...(typeof raw.collection === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(raw.collection) ? { collection: raw.collection } : {}),
    ...(mediaKinds.includes(raw.kind as MediaKind) ? { kind: raw.kind as MediaKind } : {}),
    ...(typeof raw.q === 'string' && raw.q ? { q: raw.q.replaceAll('\0', '').slice(0, 200) } : {}),
    ...(mediaSorts.includes(raw.sort as MediaSort) ? { sort: raw.sort as MediaSort } : {}),
    ...(page !== undefined ? { page } : {}),
    ...(raw.view === 'list' || raw.view === 'grid' ? { view: raw.view } : {}),
    ...(from ? { from } : {}), ...(to ? { to } : {}),
    ...(minBytes !== undefined ? { minBytes } : {}), ...(maxBytes !== undefined ? { maxBytes } : {}),
  }
}
function day(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return
  const date = new Date(value)
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return value
}
function boundedInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : undefined
}
export function mediaKey(asset: MediaIdentity): string { return `${asset.model}/${asset.id}` }

export function posterTarget(fields: readonly import('@aonida/backend/dashboard-contract').DashboardField[] | undefined): string | undefined {
  return fields?.find(field => field.name === 'poster' && field.type === 'relationship' && !field.hasMany)?.relationTo
}
