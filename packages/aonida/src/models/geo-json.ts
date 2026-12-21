import { z } from 'zod'
import { OperationError } from '../errors.js'
import { json } from './declarations.js'
import type { JSONField, JsonValue } from './types.js'

const kinds = ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection'] as const
type Geometry = typeof kinds[number]
type Options = Pick<JSONField, 'required' | 'localized' | 'immutable' | 'encrypted' | 'trackChanges' | 'label' | 'description'> & {
  geometry?: readonly Geometry[]
  maxBytes?: number
  maxPositions?: number
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}
function bounded(value: unknown, maxBytes: number) {
  let remaining = 100000
  let chars = maxBytes
  const visit = (item: unknown, depth: number): boolean => {
    if (--remaining < 0 || depth > 24) return false
    if (item === null || typeof item === 'boolean') return true
    if (typeof item === 'number') return Number.isFinite(item)
    if (typeof item === 'string') return !item.includes('\0') && (chars -= item.length) >= 0
    if (Array.isArray(item)) {
      if (item.length > remaining) return false
      for (const child of item) if (!visit(child, depth + 1)) return false
      return true
    }
    if (!object(item)) return false
    for (const key of Object.keys(item)) {
      if ((chars -= key.length) < 0 || key.includes('\0') || ['__proto__', 'prototype', 'constructor'].includes(key) ||
          !visit(item[key], depth + 1)) return false
    }
    return true
  }
  return visit(value, 0) && new TextEncoder().encode(JSON.stringify(value)).length <= maxBytes
}

function valid(input: unknown, allowed: ReadonlySet<string>, maxBytes: number, maxPositions: number) {
  if (!bounded(input, maxBytes)) return false
  let count = 0
  function position(value: unknown): value is number[] {
    return Array.isArray(value) && (value.length === 2 || value.length === 3) && ++count <= maxPositions &&
      value.every(Number.isFinite) && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90
  }
  function list(value: unknown, minimum: number, predicate: (item: unknown) => boolean) {
    return Array.isArray(value) && value.length >= minimum && value.every(predicate)
  }
  function ring(value: unknown) {
    if (!Array.isArray(value) || !list(value, 4, position)) return false
    const first = value[0] as number[], last = value.at(-1) as number[]
    return first.length === last.length && first.every((v, i) => v === last[i])
  }
  const polygon = (value: unknown) => list(value, 1, ring)
  const line = (value: unknown) => list(value, 2, position)
  function geometry(value: unknown): boolean {
    if (!object(value) || typeof value.type !== 'string' || !allowed.has(value.type)) return false
    if (value.type === 'GeometryCollection') return Object.keys(value).length === 2 && list(value.geometries, 0, geometry)
    if (Object.keys(value).length !== 2) return false
    const coords = value.coordinates
    switch (value.type) {
      case 'Point': return position(coords)
      case 'MultiPoint': return list(coords, 1, position)
      case 'LineString': return line(coords)
      case 'MultiLineString': return list(coords, 1, line)
      case 'Polygon': return polygon(coords)
      case 'MultiPolygon': return list(coords, 1, polygon)
      default: return false
    }
  }
  function feature(value: unknown) {
    return object(value) && value.type === 'Feature' && Object.keys(value).every(key => ['type', 'id', 'geometry', 'properties'].includes(key)) &&
      (value.id === undefined || typeof value.id === 'string' || typeof value.id === 'number') &&
      (value.properties === null || object(value.properties)) && geometry(value.geometry)
  }
  if (!object(input)) return false
  return input.type === 'FeatureCollection' ? Object.keys(input).length === 2 && list(input.features, 0, feature)
    : input.type === 'Feature' ? feature(input) : geometry(input)
}

export function geoJSON({ geometry = kinds, maxBytes = 1048576, maxPositions = 20000, ...options }: Options = {}) {
  if (!Array.isArray(geometry) || !geometry.length || geometry.some(type => !kinds.includes(type)) ||
      geometry.length !== new Set(geometry).size || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 1048576 ||
      !Number.isInteger(maxPositions) || maxPositions < 1 || maxPositions > 20000)
    throw new OperationError('INVALID_FIELD', 'Invalid geometry list or GeoJSON payload limits.')
  const allowed = new Set(geometry)
  return json({ ...options, validate: z.custom<JsonValue>(input => valid(input, allowed, maxBytes, maxPositions),
    'Unsupported or invalid GeoJSON geometry, coordinates or payload size.') })
}
