import { createRequire } from 'node:module'
import { z } from 'zod'
import { OperationError } from '../errors.js'
import { json, text } from './declarations.js'
import type { TextField } from './types.js'

const load = createRequire(import.meta.url)
let validator: typeof import('validator') | undefined
const formats = () => validator ??= load('validator') as typeof import('validator')
type Common = Pick<TextField, 'required' | 'localized' | 'immutable' | 'label' | 'description' | 'trackChanges' | 'encrypted' | 'sensitive'>
type Scalar = Common & Pick<TextField, 'index' | 'unique' | 'trim' | 'case' | 'unicode'>

function format(name: string, maximum: number, accepts: (value: string) => boolean) {
  const validate = z.string().refine(value => value.length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f]/.test(value) && accepts(value),
    'Invalid ' + name + '.')
  return (options: Scalar = {}) => text({ ...options, maxLength: maximum, validate })
}

export const barcode = format('EAN barcode', 14, value => /^\d+$/.test(value) && formats().isEAN(value))
export const qrCode = format('QR payload', 2048, value => new TextEncoder().encode(value).length <= 2048)
export const bic = format('BIC', 11, value => formats().isBIC(value))
export const isbn = format('ISBN', 17, value => formats().isISBN(value))
export const issn = format('ISSN', 9, value => formats().isISSN(value))
export const doi = format('DOI', 255, value => /^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i.test(value))
export const orcid = format('ORCID', 19, value => {
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(value)) return false
  let sum = 0
  for (const digit of value.slice(0, -1).replaceAll('-', '')) sum = ((sum + Number(digit)) * 2) % 11
  return '0123456789X'[(12 - sum) % 11] === value.at(-1)
})
export const domain = format('domain', 253, value => formats().isFQDN(value))
export const hostname = format('hostname', 253, value => formats().isFQDN(value, { require_tld: false }))
export const uuid = format('UUID', 36, value => formats().isUUID(value))
export const ipAddress = format('IP address', 45, value => !value.includes('%') && formats().isIP(value))
export const semver = format('semantic version', 255, value => formats().isSemVer(value))
export const mimeType = format('MIME type', 255, value => formats().isMimeType(value))
export const cron = format('cron expression', 128, value => {
  if (!/^[-\w,*/#? ]+$/.test(value) || value.trim().split(/ +/).length !== 5 || /H/.test(value)) return false
  try {
    const { CronExpressionParser } = load('cron-parser') as typeof import('cron-parser')
    CronExpressionParser.parse(value, { tz: 'UTC' })
    return true
  } catch { return false }
})

const bank = format('IBAN', 34, value => /^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(value) && formats().isIBAN(value))
export function iban(options: Omit<Scalar, 'trackChanges' | 'encrypted' | 'sensitive'> = {}) { return bank({ ...options, trackChanges: false, sensitive: true }) }
const jurisdictions = ['PL', 'DE', 'GB', 'US'] as const
type Jurisdiction = typeof jurisdictions[number]
function countryCode(country: Jurisdiction) {
  if (!jurisdictions.includes(country)) throw new OperationError('INVALID_FIELD', 'Specify PL, DE, GB or US for this identifier.')
  return country
}
export function postalCode({ country, ...options }: Scalar & { country: Jurisdiction }) {
  const code = countryCode(country)
  return format('postal code', 12, value => formats().isPostalCode(value, code))(options)
}
export function taxId({ country, ...options }: Omit<Scalar, 'trackChanges' | 'encrypted' | 'sensitive'> & { country: Jurisdiction }) {
  const locale = { PL: 'pl-PL', DE: 'de-DE', GB: 'en-GB', US: 'en-US' }[countryCode(country)]
  return format('tax identifier', 20, value => formats().isTaxID(value, locale))({ ...options, trackChanges: false, sensitive: true })
}

const hex = z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i)
export function colorPalette(options: Common = {}) {
  return json({ ...options, validate: z.array(hex).min(1).max(64) })
}
export function gradient(options: Common = {}) {
  return json({ ...options, validate: z.strictObject({
    angle: z.number().min(0).max(360),
    stops: z.array(z.strictObject({ color: hex, position: z.number().min(0).max(1) })).min(2).max(32)
      .refine(stops => stops.every((stop, i) => !i || stop.position >= stops[i - 1]!.position), 'Order stops by position.'),
  }) })
}

const networks = ['github.com', 'www.linkedin.com', 'www.instagram.com', 'x.com'] as const
export function socialLink({ hosts = networks, ...options }: Common & { hosts?: readonly typeof networks[number][] } = {}) {
  if (!Array.isArray(hosts) || !hosts.length || hosts.some(host => !networks.includes(host)) || new Set(hosts).size !== hosts.length)
    throw new OperationError('INVALID_FIELD', 'Specify distinct supported social hosts.')
  const allowed = new Set<string>(hosts)
  return format('profile URL', 256, value => {
    try {
      const url = new URL(value)
      return url.href === value && url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        !url.hash && !url.search && allowed.has(url.hostname) &&
        (url.hostname === 'www.linkedin.com' ? /^\/(in|company)\/[\w-]+\/?$/ : /^\/[\w.-]+\/?$/).test(url.pathname)
    } catch { return false }
  })(options)
}

export function signature(options: Omit<Common, 'trackChanges' | 'encrypted' | 'sensitive'> = {}) {
  const axis = z.number().min(0).max(1)
  return json({ ...options, trackChanges: false, sensitive: true, validate: z.strictObject({
    strokes: z.array(z.array(z.tuple([axis, axis])).min(2).max(512)).min(1).max(64),
  }) })
}
