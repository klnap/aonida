import { expect, test } from 'vite-plus/test'
import { canonicalTelephone } from './telephone.js'
import { Model, telephone } from './declarations.js'
import { compileAppSchema } from '../application/app-services.js'

test('canonicalizes international fixtures with full metadata and keeps significant zeros', () => {
  for (const [source, expected] of [
    ['+48 512 345 678', '+48512345678'], ['+49 30 123456', '+4930123456'],
    ['+420 601 123 456', '+420601123456'], ['+44 20 7946 0018', '+442079460018'],
    ['+1 202 555 0123', '+12025550123'], ['+1 416 555 0123', '+14165550123'],
    ['+39 02 12345678', '+390212345678'], ['+800 12345678', '+80012345678'], ['', ''],
  ]) expect(canonicalTelephone(source)).toBe(expected)
  expect(canonicalTelephone('512 345 678', { defaultCountry: 'PL', types: ['mobile'] })).toBe('+48512345678')
  expect(canonicalTelephone('02 12345678', { defaultCountry: 'IT' })).toBe('+390212345678')
  expect(canonicalTelephone('+44 20 7946 0018', { types: ['fixedLine'] })).toBe('+442079460018')
  expect(canonicalTelephone('+48 22 1234567 ext. 003', { extension: true })).toBe('+48221234567;ext=003')
  expect(canonicalTelephone('+48221234567;ext=003', { extension: true })).toBe('+48221234567;ext=003')
})

test('rejects surrounding text, invalid assignments, ambiguous types and disallowed territories', () => {
  for (const value of ['+123', '512345678', '+999123456789', '+1 200 555 0123', 'Call +48 512345678', '+48512345678 text', '+48221234567;ext=003'])
    expect(canonicalTelephone(value)).toBeUndefined()
  expect(canonicalTelephone('+14165550123', { countries: ['US'] })).toBeUndefined()
  expect(canonicalTelephone('+80012345678', { countries: ['DE'] })).toBeUndefined()
  expect(canonicalTelephone('+12025550123', { types: ['mobile'] })).toBeUndefined()
  expect(canonicalTelephone('+48512345678', { types: ['fixedLine'] })).toBeUndefined()
})

test('rejects unsupported or contradictory telephone declarations', () => {
  const compile = options => compileAppSchema({ models: [Model.collection({ name: 'contacts', fields: { phone: telephone(options) } })] })
  for (const options of [{ countries: [] }, { countries: ['ZZ'] }, { defaultCountry: 'UK' }, { types: ['unknown'] },
    { countries: ['PL'], defaultCountry: 'DE' }, { countries: ['PL'], dashboard: { preferredCountries: ['GB'] } }])
    expect(() => compile(options)).toThrow(/telephone/)
  expect(compile({ countries: ['PL'], dashboard: { preferredCountries: ['PL'], format: 'international', showFlags: true } }).models[0].fields[0].telephone.countries).toEqual(['PL'])
})

test('browser clipboard and server normalize and reject the same phone values', async () => {
  const { canonicalTelephone: browser } = await import('./telephone-browser.js')
  for (const [value, options] of [
    ['512 345 678', { defaultCountry: 'PL', types: ['mobile'] }],
    ['+48 22 1234567 ext. 003', { extension: true }],
    ['+14165550123', { countries: ['US'] }],
    ['+48', {}], ['', {}],
  ]) expect(browser(value, options)).toBe(canonicalTelephone(value, options))
})
