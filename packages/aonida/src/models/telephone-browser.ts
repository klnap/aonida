// The clipboard validator runs synchronously after its browser chunk loads.
import { parsePhoneNumberFromString } from 'libphonenumber-js/max'
import { parseTelephone, type TelephoneOptions } from '../contracts/dashboard/telephone.js'

export function canonicalTelephone(value: string, options: TelephoneOptions = {}) {
  return parseTelephone(value, options, parsePhoneNumberFromString)
}
