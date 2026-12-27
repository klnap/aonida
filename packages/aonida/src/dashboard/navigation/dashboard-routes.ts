import { isDocumentId } from 'aonida/models/identity'
import type { DocumentId } from 'aonida/models/identity'
import type { CollectionNavigation } from '../api/dashboard-queries.js'

declare module '@tanstack/history' {
  interface HistoryState {
    queryPlaygroundOrigin?: { href: string; index: number } | undefined
    settingsOrigin?: { href: string; index: number } | undefined
    mediaOrigin?: true | undefined
    collectionCreateFrom?: string | undefined
    collectionOrganizeFrom?: string | undefined
    collectionNavigation?: CollectionNavigation | undefined
  }
}

/** TanStack route patterns relative to the configured Dashboard base path. */
export const dashboardRoutes = {
  home: '/',
  model: '/$model',
  modelIndex: '/$model/',
  create: '/$model/create',
  organize: '/$model/organize',
  document: '/$model/$id',
  media: '/media',
  mediaDetail: '/media/$id',
  trash: '/trash',
  health: '/content-health',
  playground: '/ui-playground',
  settings: '/settings',
  settingsSubpage: '/settings/$',
  extensionRecord: '/extensions/$extension/$contribution/$recordId',
  extension: '/extensions/$extension/$contribution',
} as const

declare const __AONIDA_DASHBOARD_PATH__: string
export const dashboardBasePath = typeof __AONIDA_DASHBOARD_PATH__ === 'string' ? __AONIDA_DASHBOARD_PATH__ : '/dashboard'
export const dashboardSegmentPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Static first path segments owned by built-in Dashboard routes. */
export const dashboardReservedSegments = [
  'media',
  'trash',
  'content-health',
  'content-calendar',
  'ui-playground',
  'settings',
  'access-management',
  'account',
  'inbox',
  'extensions',
  '_assets',
] as const

const reservedSegments = new Set<string>(dashboardReservedSegments)

export function isDashboardReservedSegment(segment: string): boolean {
  return reservedSegments.has(segment.toLowerCase())
}

export function dashboardModelPath(model: string): string {
  return `${dashboardBasePath}/${encodeURIComponent(model)}`
}

export function dashboardCreatePath(model: string): string {
  return `${dashboardModelPath(model)}/create`
}

export function dashboardDocumentPath(model: string, id: string): string {
  return `${dashboardModelPath(model)}/${encodeURIComponent(id)}`
}

export function dashboardPagePath(path: string): string {
  return `${dashboardBasePath}${path}`
}

export function dashboardExtensionPath(extension: string, contribution: string, recordId?: string): string {
  if (recordId !== undefined && !isDocumentId(recordId)) throw Error('Expected a document ID.')
  return `${dashboardBasePath}/extensions/${encodeURIComponent(extension)}/${encodeURIComponent(contribution)}${recordId ? '/' + recordId : ''}`
}

/** An asset's identity includes its upload collection. */
export function dashboardMediaId(model: string, id: string): string {
  return `${model}~${id}`
}

export function parseDashboardMediaId(value: unknown): { model: string; id: DocumentId } | undefined {
  if (typeof value !== 'string') return undefined
  const [model, id, extra] = value.split('~')
  if (!model || !dashboardSegmentPattern.test(model) || !isDocumentId(id) || extra !== undefined) return undefined
  return { model, id }
}
