import type { CompiledModel } from '../models/schema.js'
import { encodeSource } from '../presentation/stega.js'
import type { FindInput, LocalDocument } from '../../../modules/content/types.js'
import type { ContentReleaseDatabaseOperations } from '../../../modules/content/publication/persistence.js'
import { OperationError } from '../errors.js'

type Release = NonNullable<FindInput['perspective']>
type View = 'draft' | 'published' | Release | { readonly at: string }
type Context = {
  readonly perspective: View
  readonly locale?: string
  readonly model?: string
  readonly documentId?: string
  readonly mode?: 'share' | 'live'
  readonly reportDocument?: (model: string, documentId: string) => void
}
export type PresentationInput = View | Context
export type PublicRead<T> = T extends unknown ? Omit<T, 'perspective'> & { readonly presentation?: PresentationInput } : never

type Resolver = { __aonidaResolvePresentation?: () => Promise<Context | undefined> }
type Schedule = Pick<ContentReleaseDatabaseOperations, 'listScheduledRange'> & Partial<Pick<ContentReleaseDatabaseOperations, 'get'>>

export async function presentationQuery<T extends { model: string; locale?: string; presentation?: PresentationInput }>(
  input: T, releases?: Schedule, localized = true, publishing = true,
) {
  const { presentation, ...query } = input
  const context = await viewContext(presentation)
  if (!context) return query
  const { perspective, locale } = context
  if (localized && locale && !query.locale) query.locale = locale
  if (context.mode === 'share' && context.model !== input.model) return { ...query, stage: 'published' as const }
  // Session identity survives a slug edit. Never broaden a shared read to other records.
  if (context.mode === 'share' && (!context.documentId || ('id' in input && input.id !== context.documentId)))
    throw new OperationError('RECORD_ACCESS_DENIED', 'This share is restricted to one document.')
  const slugLookup = context.mode === 'live' && context.model === input.model && 'where' in input &&
    input.where && typeof input.where === 'object' && Object.keys(input.where).length === 1 && 'slug' in input.where
  const scope = (context.mode === 'share' || slugLookup) && context.documentId && !('id' in input)
    ? { ...query, where: { id: { eq: context.documentId } } } : query
  if (typeof perspective === 'string') return publishing ? { ...scope, stage: perspective } : scope
  if (!('at' in perspective)) {
    if (perspective.release && perspective.version === undefined && releases?.get) {
      const current = await releases.get(perspective.release)
      if (!current) throw new OperationError('RECORD_ACCESS_DENIED', 'Release unavailable.')
      return { ...scope, perspective: { ...perspective, version: current.version } }
    }
    return { ...scope, perspective }
  }
  const instant = Date.parse(perspective.at)
  if (!Number.isFinite(instant) || !releases) throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid Presentation time.')
  const scheduled = await releases.listScheduledRange({ from: new Date(0).toISOString(), to: new Date(instant + 1).toISOString(), limit: 1000 })
  if (scheduled.length === 1000) throw new OperationError('QUERY_VALIDATION_ERROR', 'Presentation schedule exceeds the preview limit.')
  const layers = scheduled.filter(entry => entry.status === 'scheduled' &&
    (!entry.scheduledAt || Date.parse(entry.scheduledAt) <= instant)).reverse().map(({ id: release, version }) => ({ release, version }))
  return { ...scope, perspective: { layers, at: new Date(instant).toISOString() } }
}

async function viewContext(value?: PresentationInput): Promise<Context | undefined> {
  if (value === undefined) return (globalThis as Resolver).__aonidaResolvePresentation?.()
  return typeof value === 'object' && 'perspective' in value ? value : { perspective: value }
}

// Add field sources only after document and field authorization. Links, slugs,
// identifiers and machine-readable strings must remain byte-for-byte unchanged.
export async function sourceDocument(document: LocalDocument | null, model: CompiledModel | undefined, input?: PresentationInput) {
  if (!document || !model?.presentation) return document
  const context = await viewContext(input)
  if (context?.mode !== 'live') return document
  context.reportDocument?.(model.id, document.id)
  const result = { ...document }
  for (const field of model.fields) {
    if (field.sensitive || field.encrypted || field.name === 'slug' || !['text', 'textarea'].includes(field.type)) continue
    const text = document[field.name]
    if (typeof text === 'string') result[field.name] = encodeSource(text, { model: model.id, documentId: document.id, field: field.name })
  }
  return result
}
