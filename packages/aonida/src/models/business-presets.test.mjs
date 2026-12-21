import { expect, test } from 'vite-plus/test'
import * as fields from './business-presets.js'
import { compileAppSchema } from '../application/app-services.js'
import { Model } from './declarations.js'

const cases = [
  ['barcode', '4006381333931', '4006381333932'],
  ['qrCode', 'https://example.org/product/123', '界'.repeat(800)],
  ['iban', 'GB82WEST12345698765432', 'GB83WEST12345698765432'],
  ['bic', 'DEUTDEFF', 'DEUTDE'],
  ['taxId', '5260250274', '5260250275', { country: 'PL' }],
  ['postalCode', '00-001', '001', { country: 'PL' }],
  ['isbn', '9780306406157', '9780306406158'],
  ['issn', '0378-5955', '0378-5956'],
  ['orcid', '0000-0002-1825-0097', '0000-0002-1825-0098'],
  ['doi', '10.1000/182', '10.1/'],
  ['ipAddress', '2001:db8::1', '300.0.0.0'],
  ['domain', 'example.org', 'localhost'],
  ['hostname', 'server-1', 'https://example.org'],
  ['uuid', '123e4567-e89b-42d3-a456-426614174000', 'uuid'],
  ['semver', '1.2.3-beta.1+123', '01.2.3'],
  ['cron', '*/10 * * * *', '72 * * * *'],
  ['mimeType', 'application/pdf', '.pdf'],
  ['gradient', { angle: 90, stops: [{ position: 0, color: '#ffffff' }, { position: 1, color: '#000000' }] }, 'url(script)'],
  ['colorPalette', ['#ffeecc', '#000000ff'], ['red']],
  ['socialLink', 'https://github.com/example', 'https://github.com.evil.example/example'],
  ['signature', { strokes: [[[0, 0], [1, 1]]] }, { strokes: [[[0, 2], [1, 1]]] }],
]
test.each(cases)('%s compiles, preserves valid values and rejects malformed values', (name, valid, invalid, options) => {
  const declaration = fields[name](options)
  const model = Model.collection({ name: 'catalog', fields: { code: declaration } })
  expect(compileAppSchema({ models: [model] }).models[0].fields[0].validate.parse(valid)).toEqual(valid)
  expect(declaration.validate.safeParse(invalid).success).toBe(false)
})
