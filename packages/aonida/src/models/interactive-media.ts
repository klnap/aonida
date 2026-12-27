import { imageMapConfig } from './image-map-config.js'
import { z } from 'zod'
import { OperationError } from '../errors.js'
import { array, group, json, type FieldMap } from './declarations.js'
import { image } from './media-presets.js'
import type { GroupField } from './types.js'

type Common = Pick<GroupField, 'localized' | 'label' | 'description' | 'encrypted' | 'trackChanges' | 'immutable'>
const providers = ['youtube', 'vimeo', 'spotify', 'soundcloud', 'figma'] as const
const embedValue = z.strictObject({ provider: z.enum(providers), url: z.string().max(2048) })

function approvedUrl({ provider, url }: z.infer<typeof embedValue>) {
  if (!/^https:\/\//.test(url) || /[\s\\\u0000-\u001f\u007f]/.test(url)) return false
  let address: URL
  try { address = new URL(url) } catch { return false }
  const { hostname, pathname, username, password, port, hash, search, searchParams } = address
  if (username || password || port || hash || (search && (provider !== 'youtube' || pathname !== '/watch'))) return false
  switch (provider) {
    case 'youtube':
      if (hostname === 'youtu.be') return /^\/[\w-]{11}$/.test(pathname)
      return ['www.youtube.com', 'youtube.com'].includes(hostname) &&
        (pathname === '/watch' && searchParams.size === 1 && /^[\w-]{11}$/.test(searchParams.get('v') ?? '') ||
         /^\/(?:shorts|embed)\/[\w-]{11}$/.test(pathname))
    case 'vimeo': return ['vimeo.com', 'www.vimeo.com'].includes(hostname) && /^\/\d{1,15}$/.test(pathname)
    case 'spotify': return hostname === 'open.spotify.com' && /^\/(track|album|playlist|episode|show)\/[A-Za-z0-9]{22}$/.test(pathname)
    case 'soundcloud': return hostname === 'soundcloud.com' && /^\/[\w-]+\/[\w-]+$/.test(pathname)
    case 'figma': return ['figma.com', 'www.figma.com'].includes(hostname) && /^\/(file|design|proto)\/[a-zA-Z0-9]+(?:\/[\w-]+)?$/.test(pathname)
  }
}

function subset<T extends string>(choices: readonly T[], allowed: readonly T[]) {
  if (!Array.isArray(choices) || !choices.length || new Set(choices).size !== choices.length ||
      choices.some(key => !allowed.includes(key))) throw new OperationError('INVALID_FIELD', 'Expected distinct supported choices.')
  return new Set(choices)
}

export function embed({ providers: choices, ...options }: Common & { providers: readonly typeof providers[number][] }) {
  const allowed = subset(choices, providers)
  return json({ ...options, validate: embedValue.refine(value => allowed.has(value.provider) && approvedUrl(value),
    'Expected a supported HTTPS resource URL for the selected provider.') })
}

const shapes = ['point', 'rectangle', 'polygon'] as const
const coordinate = z.number().min(0).max(1)
const point = z.strictObject({ x: coordinate, y: coordinate })
const geometry = z.discriminatedUnion('type', [
  point.extend({ type: z.literal('point') }),
  point.extend({ type: z.literal('rectangle'), width: coordinate.positive(), height: coordinate.positive() }),
  z.strictObject({ type: z.literal('polygon'), points: z.array(point).min(3).max(128) }),
]).refine(value => {
  if (value.type === 'rectangle') return value.x + value.width <= 1 && value.y + value.height <= 1
  if (value.type !== 'polygon') return true
  const points = value.points
  if (new Set(points.map(p => p.x + ',' + p.y)).size !== points.length) return false
  return points.reduce((area, p, i) => {
    const next = points[(i + 1) % points.length]!
    return area + p.x * next.y - p.y * next.x
  }, 0) !== 0
}, 'Expected a non-degenerate shape inside the oriented source image.')

export function imageMap<const F extends FieldMap>({ shapes: choices = shapes, fields, to, ...options }:
  Common & { fields: F; shapes?: readonly typeof shapes[number][]; to?: string }): {
    readonly type: 'group'
    readonly fields: readonly import('./types.js').Field[]
    readonly [imageMapConfig]: import('./image-map-config.js').ImageMapConfig
  } {
  const allowed = subset(choices, shapes)
  return Object.assign(group({ ...options, schema: {
    source: image({ ...(to !== undefined && { to }) }),
    markers: array({ maxRows: 500, schema: {
      geometry: json({ validate: geometry.refine(value => allowed.has(value.type), 'Shape unavailable.') }),
      metadata: group({ schema: fields }),
    } }),
  } }), { [imageMapConfig]: { shapes: [...allowed] } })
}
