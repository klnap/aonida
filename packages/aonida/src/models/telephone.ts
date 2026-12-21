import { createRequire } from 'node:module'
import type { CountryCode, PhoneNumberType } from 'libphonenumber-js/max'
import { fail } from '../errors.js'
import type { Field } from './types.js'

const numberTypes = {
  mobile: 'MOBILE', fixedLine: 'FIXED_LINE', fixedLineOrMobile: 'FIXED_LINE_OR_MOBILE',
  tollFree: 'TOLL_FREE', premiumRate: 'PREMIUM_RATE', sharedCost: 'SHARED_COST',
  voip: 'VOIP', personalNumber: 'PERSONAL_NUMBER', pager: 'PAGER', uan: 'UAN', voicemail: 'VOICEMAIL',
} as const satisfies Record<string, PhoneNumberType>

export interface TelephoneOptions {
  readonly defaultCountry?: CountryCode
  readonly countries?: readonly CountryCode[]
  readonly types?: readonly (keyof typeof numberTypes)[]
  readonly extension?: boolean
}

export interface TelephonePresentation {
  readonly preferredCountries?: readonly CountryCode[]
  readonly showFlags?: boolean
  readonly format?: 'national' | 'international'
}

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
  if (!value) return ''
  if (value.length > 250) return
  const input = value.trim()
  if (!options.defaultCountry && !input.startsWith('+')) return
  const phone = library().parsePhoneNumberFromString(input, {
    extract: false, ...(options.defaultCountry && { defaultCountry: options.defaultCountry }),
  })
  if (!phone?.isValid() || phone.ext && !options.extension) return
  if (options.countries && (!phone.country || !options.countries.includes(phone.country))) return
  if (options.types && !options.types.some(type => numberTypes[type] === phone.getType())) return
  return phone.ext ? phone.number + ';ext=' + phone.ext : phone.number
}
