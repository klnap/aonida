import type { CountryCode, PhoneNumberType } from 'libphonenumber-js/max'
export const numberTypes = {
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

export function parseTelephone(value: string, options: TelephoneOptions, parse: typeof import('libphonenumber-js/max').parsePhoneNumberFromString): string | undefined {
  if (!value) return ''
  if (value.length > 250) return
  const input = value.trim()
  if (!options.defaultCountry && !input.startsWith('+')) return
  const phone = parse(input, {
    extract: false, ...(options.defaultCountry && { defaultCountry: options.defaultCountry }),
  })
  if (!phone?.isValid() || phone.ext && !options.extension) return
  if (options.countries && (!phone.country || !options.countries.includes(phone.country))) return
  if (options.types && !options.types.some(type => numberTypes[type] === phone.getType())) return
  return phone.ext ? phone.number + ';ext=' + phone.ext : phone.number
}
