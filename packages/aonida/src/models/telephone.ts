import { createRequire } from 'node:module'
import type { CountryCode } from 'libphonenumber-js/max'
import { fail } from '../errors.js'
import type { Field } from './types.js'

import { numberTypes, parseTelephone, type TelephoneOptions, type TelephonePresentation } from '../contracts/dashboard/telephone.js'
export type { TelephoneOptions, TelephonePresentation } from '../contracts/dashboard/telephone.js'

let metadata: typeof import('libphonenumber-js/max') | undefined
const library = () => metadata ??= createRequire(import.meta.url)('libphonenumber-js/max') as typeof import('libphonenumber-js/max')

export function telephoneOptions(field: Field, path: string): TelephoneOptions {
  const { defaultCountry, countries, types, extension } = field as TelephoneOptions
  const { preferredCountries, showFlags, format } = (field.admin ?? {}) as TelephonePresentation
  const country = (value: unknown) => typeof value === 'string' && library().isSupportedCountry(value)
  const enabled = (code: CountryCode) => country(code) && (!countries || countries.includes(code))
  const list = (values: unknown) => Array.isArray(values) && values.length > 0 && values.length === new Set(values).size
  if (countries !== undefined && (!list(countries) || !countries.every(country)) ||
      defaultCountry !== undefined && !enabled(defaultCountry) ||
      types !== undefined && (!list(types) || !types.every(type => typeof type === 'string' && Object.hasOwn(numberTypes, type))) ||
      extension !== undefined && typeof extension !== 'boolean' ||
      preferredCountries !== undefined && (!list(preferredCountries) || !preferredCountries.every(enabled)) ||
      showFlags !== undefined && typeof showFlags !== 'boolean' ||
      format !== undefined && format !== 'national' && format !== 'international')
    fail('INVALID_FIELD', `Invalid telephone countries, types, extension or presentation at "${path}".`)
  return { ...(defaultCountry && { defaultCountry }), ...(countries && { countries: [...countries] }),
    ...(types && { types: [...types] }), ...(extension && { extension }) }
}

export function canonicalTelephone(value: string, options: TelephoneOptions = {}): string | undefined {
  return value ? parseTelephone(value, options, library().parsePhoneNumberFromString) : ''
}
