import type { DashboardModel } from './types.js'
import type { TranslationFilter } from '../../../../modules/content/types.js'

export function translationFilter(value: unknown): TranslationFilter | undefined {
  return value === 'missing' || value === 'exists' || value === 'published' || value === 'unpublished' ? value : undefined
}

export function getDocumentTitle(model: DashboardModel, values: Readonly<Record<string, unknown>>): string | undefined {
  const title = model.titleField ? values[model.titleField] : undefined
  return typeof title === 'string' && title.trim() ? title : undefined
}
