import type { TFunction } from 'i18next'
import type { DashboardModel } from './types.js'


export function humanize(value: string): string { return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/^./, char => char.toUpperCase()) }
export function displayValue(value: unknown, t: TFunction<'dashboard'>): string {
  if (value === null || value === undefined || value === '') return t('common.actions.blank')
  if (typeof value === 'number' && Number.isFinite(value)) return t('common.content.numberValue', { value })
  if (typeof value === 'boolean') return t(value ? 'common.content.yes' : 'common.content.no')
  if (typeof value === 'object') return t('common.content.structuredValue')
  return String(value)
}
export function formatDate(value: string, language?: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  // A date-only field has no time zone. Timestamp formatting keeps the browser's zone.
  return new Intl.DateTimeFormat(language, dateOnly
    ? { dateStyle: 'medium', timeZone: 'UTC' }
    : { dateStyle: 'medium', ...(value.includes('T') ? { timeStyle: 'short' } : {}) }).format(date)
}

export function formatFileSize(bytes: number, language: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const
  let scale = 0
  while (scale < units.length - 1 && bytes >= 1024 ** (scale + 1)) scale++
  return new Intl.NumberFormat(language, { style: 'unit', unit: units[scale]!, unitDisplay: 'short', maximumFractionDigits: scale ? 1 : 0 })
    .format(bytes / 1024 ** scale)
}

export function formatDuration(seconds: number, language: string): string {
  const duration = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const minutes = new Intl.NumberFormat(language, { useGrouping: false }).format(Math.floor(duration / 60))
  const remainder = new Intl.NumberFormat(language, { useGrouping: false, minimumIntegerDigits: 2 }).format(duration % 60)
  return `${minutes}:${remainder}`
}
export function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

export function creationTitle(model: DashboardModel, t: TFunction<'dashboard'>) {
  return model.upload ? t('editor.creation.uploadTitle') : model.labels?.singular ? t('editor.creation.namedTitle', { model: model.labels.singular }) : t('editor.creation.title')
}

