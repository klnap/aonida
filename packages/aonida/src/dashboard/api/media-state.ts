import { prependFilterConditions } from 'aonida/contracts/dashboard'
import type { FilterCondition, FilterExpression } from 'aonida/contracts/dashboard'
import { queryOptions } from '@tanstack/react-query'
import type { DashboardClient } from './client.js'
import { mediaKinds, mediaSorts, parseMediaFilterExpression } from 'aonida/contracts/dashboard'
import type { MediaIdentity, MediaKind, MediaSort } from '@aonida/modules/browser'

export const mediaQueryKey = ['dashboard', 'media'] as const
export const mediaUsageKey = ['dashboard', 'media-usage'] as const
export const mediaRetirementKey = ['dashboard', 'media-retirement'] as const

export function parseTagFilter(raw: unknown): import('aonida/contracts/dashboard').TagFilter | undefined {
  if (!raw || typeof raw !== 'object') return
  if ('untagged' in raw && raw.untagged === true) return { untagged:true }
  if (!('ids' in raw) || !Array.isArray(raw.ids) || !raw.ids.length || raw.ids.length > 50 ||
    !raw.ids.every(id => typeof id === 'string' && /^tag_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(id))) return
  return { ids:raw.ids, match:'match' in raw && raw.match === 'all' ? 'all' : 'any',
    includeDescendants:'includeDescendants' in raw && raw.includeDescendants === true }
}

export interface MediaViewState {
  readonly tags?: import('aonida/contracts/dashboard').TagFilter | undefined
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

export function mediaCatalogOptions(client: DashboardClient, state: MediaViewState, models: readonly string[], allowedKinds?: readonly MediaKind[], cursor?: { after?: string; before?: string }) {
  const collection = state.collection
  const kind = state.kind && (!allowedKinds || allowedKinds.includes(state.kind)) ? state.kind : undefined
  const { from, to, minBytes, maxBytes } = state
  const invalidRange = invalidMediaFilterRange(state)
  const input = {
    ...(state.tags ? { tags:state.tags } : {}),
    model: collection === undefined ? models : [collection],
    ...(state.filterExpression?.length ? { filterExpression: state.filterExpression } : {}),
    ...(kind ? { kinds: [kind] } : allowedKinds ? { kinds: allowedKinds } : {}),
    pagination: cursor ? { mode: 'cursor' as const, limit: mediaPageSize, ...cursor } : { mode: 'page' as const, page: state.page ?? 1, limit: mediaPageSize, total: true },
    ...(state.sort ? { sort: state.sort } : {}), ...(state.q ? { search: state.q } : {}),
    ...(from ? { from: new Date(from).toISOString() } : {}),
    ...(to ? { to: new Date(Date.parse(to) + 86_400_000).toISOString() } : {}),
    ...(minBytes !== undefined ? { minBytes } : {}), ...(maxBytes !== undefined ? { maxBytes } : {}),
  }
  return { invalidRange, options: queryOptions({
    queryKey: [...mediaQueryKey, input] as const,
    queryFn: ({ signal }) => client.mediaCatalog(input, signal),
    staleTime: 20_000,
    retryOnMount: false, // The route may already have awaited a failed cold read.
    enabled: !invalidRange && models.length > 0 && (collection === undefined || models.includes(collection)),
  }) }
}
export function normalizeMediaView(raw: Record<string, unknown>): MediaViewState {
  const page = boundedInteger(raw.page, 1, 10000)
  const minBytes = boundedInteger(raw.minBytes, 0)
  const maxBytes = boundedInteger(raw.maxBytes, 0)
  const from = day(raw.from), to = day(raw.to)
  const filterExpression = parseMediaFilterExpression(raw.filterExpression)
  const tags = parseTagFilter(raw.tags)
  return {
    ...(tags ? { tags } : {}),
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

export function posterTarget(fields: readonly import('aonida/contracts/dashboard').DashboardField[] | undefined): string | undefined {
  return fields?.find(field => field.name === 'poster' && field.type === 'relationship' && !field.hasMany)?.relationTo
}
