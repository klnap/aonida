import { ConfigurationError } from '../../errors.js'

export interface EmailBrandingTheme {
  readonly backgroundColor?: string
  readonly foregroundColor?: string
  readonly accentColor?: string
  readonly button?: {
    readonly backgroundColor?: string
    readonly foregroundColor?: string
    readonly borderRadius?: number
  }
}

/** App-scoped presentation data. It cannot change message copy, recipients, links, or credentials. */
export interface EmailBranding {
  readonly name?: string
  readonly logoUrl?: string
  readonly theme?: EmailBrandingTheme
}

const color = /^#[0-9a-f]{6}$/i
const defaults = { backgroundColor: '#f7f7f8', foregroundColor: '#202124', accentColor: '#1f2937' }

export function validateEmailBranding(value: unknown): EmailBranding | undefined {
  if (value === undefined) return
  if (!isRecord(value) || Object.keys(value).some(key => !['name', 'logoUrl', 'theme'].includes(key)))
    throw new ConfigurationError('Email branding supports only name, logoUrl, and theme.')
  if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 160 || /[\p{Cc}<>]/u.test(value.name)))
    throw new ConfigurationError('Email branding name must be readable text up to 160 characters.')
  if (value.logoUrl !== undefined) {
    if (typeof value.logoUrl !== 'string' || !URL.canParse(value.logoUrl))
      throw new ConfigurationError('Email branding logoUrl must be an HTTPS image URL.')
    const url = new URL(value.logoUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new ConfigurationError('Email branding logoUrl must be an HTTPS image URL without credentials or fragments.')
  }
  if (value.theme === undefined) return Object.freeze({
    ...(value.name === undefined ? {} : { name: value.name.trim() }),
    ...(value.logoUrl === undefined ? {} : { logoUrl: value.logoUrl }),
  })
  if (!isRecord(value.theme) || Object.keys(value.theme).some(key => !['backgroundColor', 'foregroundColor', 'accentColor', 'button'].includes(key)))
    throw new ConfigurationError('Email branding theme contains an unsupported setting.')
  const theme = value.theme
  const backgroundColor = themeColor(theme.backgroundColor, 'backgroundColor')
  const foregroundColor = themeColor(theme.foregroundColor, 'foregroundColor')
  const accentColor = themeColor(theme.accentColor, 'accentColor')
  let button: EmailBrandingTheme['button']
  if (theme.button !== undefined) {
    if (!isRecord(theme.button) || Object.keys(theme.button).some(key => !['backgroundColor', 'foregroundColor', 'borderRadius'].includes(key)))
      throw new ConfigurationError('Email branding button contains an unsupported setting.')
    const background = themeColor(theme.button.backgroundColor, 'button backgroundColor')
    const foreground = themeColor(theme.button.foregroundColor, 'button foregroundColor')
    const borderRadius = theme.button.borderRadius
    if (borderRadius !== undefined && (typeof borderRadius !== 'number' || !Number.isInteger(borderRadius) || borderRadius < 0 || borderRadius > 24))
      throw new ConfigurationError('Email branding button borderRadius must be an integer from 0 to 24.')
    if (contrast(background ?? accentColor ?? defaults.accentColor, foreground ?? '#ffffff') < 4.5)
      throw new ConfigurationError('Email branding button colors must meet 4.5:1 contrast.')
    button = Object.freeze({
      ...(background === undefined ? {} : { backgroundColor: background }),
      ...(foreground === undefined ? {} : { foregroundColor: foreground }),
      ...(borderRadius === undefined ? {} : { borderRadius }),
    })
  }
  const accent = accentColor ?? defaults.accentColor
  if (contrast(accent, '#ffffff') < 4.5)
    throw new ConfigurationError('Email branding accentColor must meet 4.5:1 contrast against the message background.')
  if (contrast(foregroundColor ?? defaults.foregroundColor, '#ffffff') < 4.5)
    throw new ConfigurationError('Email branding foregroundColor must meet 4.5:1 contrast against the message background.')
  return Object.freeze({
    ...(value.name === undefined ? {} : { name: value.name.trim() }),
    ...(value.logoUrl === undefined ? {} : { logoUrl: value.logoUrl }),
    theme: Object.freeze({
      ...(backgroundColor === undefined ? {} : { backgroundColor }),
      ...(foregroundColor === undefined ? {} : { foregroundColor }),
      ...(accentColor === undefined ? {} : { accentColor }),
      ...(button === undefined ? {} : { button }),
    }),
  })
}

function themeColor(value: unknown, name: string): string | undefined {
  if (value === undefined) return
  if (typeof value !== 'string' || !color.test(value)) throw new ConfigurationError('Email branding ' + name + ' must be a six-digit hex color.')
  return value.toLowerCase()
}
function contrast(first: string, second: string): number {
  const light = Math.max(luminance(first), luminance(second))
  const dark = Math.min(luminance(first), luminance(second))
  return (light + 0.05) / (dark + 0.05)
}
function luminance(value: string): number {
  const channels = [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
