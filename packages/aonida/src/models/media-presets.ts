import { z } from 'zod'
import { OperationError } from '../errors.js'
import { media, array } from './declarations.js'
import type { AssetUsageField } from './types.js'

const pixels = z.int().positive().max(1000000)
const duration = z.number().positive()
const base = {
  accept: z.array(z.string().regex(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/)).min(1).max(128).optional(),
  maxSize: z.int().positive().optional(),
}
const visual = {
  minWidth: pixels.optional(), maxWidth: pixels.optional(), minHeight: pixels.optional(), maxHeight: pixels.optional(),
  aspectRatio: z.string().regex(/^[1-9]\d{0,5}:[1-9]\d{0,5}$/).optional(),
  focalPoint: z.boolean().optional(), crop: z.boolean().optional(), requireAlt: z.boolean().optional(),
}
const timed = { minDuration: duration.optional(), maxDuration: duration.optional() }
const policy = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('image'), ...base, ...visual }),
  z.strictObject({ kind: z.literal('video'), ...base, ...visual, ...timed }),
  z.strictObject({ kind: z.literal('audio'), ...base, ...timed }),
  z.strictObject({ kind: z.literal('file'), ...base }),
])
export type MediaPolicy = z.infer<typeof policy>
export function mediaPolicy(input: unknown): MediaPolicy {
  const result = policy.safeParse(input)
  if (!result.success) throw new OperationError('INVALID_FIELD', 'Invalid media usage constraints.')
  const p = result.data
  if ('minWidth' in p && p.minWidth! > p.maxWidth! || 'minHeight' in p && p.minHeight! > p.maxHeight! ||
      'minDuration' in p && p.minDuration! > p.maxDuration!)
    throw new OperationError('INVALID_FIELD', 'Media minimum exceeds maximum.')
  return p
}
type Common = Pick<AssetUsageField, 'required' | 'localized' | 'immutable' | 'label' | 'description' | 'encrypted' | 'trackChanges'> & { to?: string }
type Options<K> = Partial<Omit<Extract<MediaPolicy, { kind: K }>, 'kind'>> & Common
function preset<K extends MediaPolicy['kind']>(kind: K) {
  return ({ required, localized, immutable, label, description, encrypted, trackChanges, to, ...constraints }: Options<K> = {}) =>
    media({ ...(to !== undefined && { to }), ...(required !== undefined && { required }),
      ...(localized !== undefined && { localized }), ...(immutable !== undefined && { immutable }),
      ...(label !== undefined && { label }), ...(description !== undefined && { description }),
      ...(encrypted !== undefined && { encrypted }), ...(trackChanges !== undefined && { trackChanges }), usage: mediaPolicy({ ...constraints, kind }) })
}
export const image = preset('image')
export const video = preset('video')
export const audio = preset('audio')
export const file = preset('file')
export function gallery({ min, max, to, ...options }: Common & { min?: number; max?: number } = {}) {
  return array({ ...options, ...(min !== undefined && { minRows: min }), ...(max !== undefined && { maxRows: max }),
    fields: { asset: image({ required: true, ...(to !== undefined && { to }) }) } })
}
