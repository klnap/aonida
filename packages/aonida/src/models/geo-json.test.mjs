import { expect, test } from 'vite-plus/test'
import { geoJSON } from './geo-json.js'

const point = { type: 'Point', coordinates: [21.01, 52.22, 100] }
const ring = [[0, 0], [1, 0], [1, 1], [0, 0]]
const polygon = { type: 'Polygon', coordinates: [ring] }
const feature = geometry => ({ type: 'Feature', properties: { label: 'Area' }, geometry })
const collection = (...features) => ({ type: 'FeatureCollection', features })

test('supports seven geometry shapes and structured feature collections', () => {
  const shape = { type: 'GeometryCollection', geometries: [
    point, polygon, { type: 'MultiPoint', coordinates: ring }, { type: 'LineString', coordinates: ring },
    { type: 'MultiLineString', coordinates: [ring] }, { type: 'MultiPolygon', coordinates: [[ring]] },
  ] }
  const input = collection(feature(shape))
  expect(geoJSON().validate.parse(input)).toEqual(input)
  expect(geoJSON({ geometry: ['Polygon'] }).validate.parse(feature(polygon))).toEqual(feature(polygon))
  expect(geoJSON({ geometry: ['Polygon'] }).validate.safeParse(input).success).toBe(false)
})

test('rejects invalid coordinates, open rings, incompatible wrappers and unsafe sizes', () => {
  const schema = geoJSON().validate
  for (const coordinates of [[181, 0], [0, 91], [1, 2, NaN], [1], [1, 2, 3, 4], ['0', '0']])
    expect(schema.safeParse({ ...point, coordinates }).success).toBe(false)
  const cycle = { type: 'GeometryCollection', geometries: [] }
  cycle.geometries.push(cycle)
  for (const input of [{ ...polygon, coordinates: [[...ring.slice(0, 3), [1, 2]]] }, collection(point), cycle,
    { ...feature(point), properties: ['invalid'] }, { ...point, crs: 'custom' }])
    expect(schema.safeParse(input).success).toBe(false)
  expect(geoJSON({ maxBytes: 16 }).validate.safeParse(point).success).toBe(false)
  expect(geoJSON({ maxPositions: 3 }).validate.safeParse(polygon).success).toBe(false)
  expect(() => geoJSON({ geometry: ['Triangle'] })).toThrow()
})
