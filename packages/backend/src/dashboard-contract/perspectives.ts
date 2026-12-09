import { parseFilterExpression } from '../filter-expression.js'
import type { FilterExpression } from '../filter-expression.js'

export interface TablePerspective {
  readonly id: string
  readonly name: string
  readonly columns: { readonly order: readonly string[]; readonly visibility: Readonly<Record<string, boolean>>; readonly widths: Readonly<Record<string, number>> }
  readonly filterExpression?: FilterExpression
  readonly filters: Readonly<Record<string, unknown>>
  readonly sorting: { readonly id: string; readonly desc: boolean }
}
export interface TablePerspectives { readonly version: 1; readonly activeId?: string; readonly defaultId?: string; readonly items: readonly TablePerspective[] }
export interface StoredTablePerspectives { readonly preference: TablePerspectives; readonly revision: number | null }
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const tableIdPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 4) return false
  if (value === null || typeof value === 'string') return typeof value !== 'string' || value.length <= 2048
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'boolean') return true
  if (Array.isArray(value)) return value.length <= 64 && value.every(item => safeValue(item, depth + 1))
  return plain(value) && Object.keys(value).length <= 16 && Object.entries(value).every(([key, item]) => key.length <= 64 && safeValue(item, depth + 1))
}
export function parseTablePerspectives(raw: unknown): TablePerspectives | undefined {
  if (!plain(raw) || raw.version !== 1 || !Array.isArray(raw.items) || raw.items.length > 50) return
  const items: TablePerspective[] = []
  const ids = new Set<string>()
  for (const candidate of raw.items) {
    if (!plain(candidate) || typeof candidate.id !== 'string' || !idPattern.test(candidate.id) || ids.has(candidate.id) || typeof candidate.name !== 'string' || !candidate.name.trim() || candidate.name.length > 80 || !plain(candidate.columns) || !Array.isArray(candidate.columns.order) || !plain(candidate.columns.visibility) || !plain(candidate.columns.widths) || !plain(candidate.filters) || !plain(candidate.sorting) || typeof candidate.sorting.id !== 'string' || candidate.sorting.id !== '' && !idPattern.test(candidate.sorting.id) || typeof candidate.sorting.desc !== 'boolean') return
    const { order, visibility, widths } = candidate.columns
    if (order.length > 100 || order.some(id => typeof id !== 'string' || !idPattern.test(id)) || Object.keys(visibility).length > 100 || Object.entries(visibility).some(([id, value]) => !idPattern.test(id) || typeof value !== 'boolean') || Object.keys(widths).length > 100 || Object.entries(widths).some(([id, value]) => !idPattern.test(id) || typeof value !== 'number' || !Number.isFinite(value) || value < 32 || value > 1200) || Object.keys(candidate.filters).length > 100 || !safeValue(candidate.filters)) return
    const filterExpression = candidate.filterExpression === undefined ? undefined : parseFilterExpression(candidate.filterExpression)
    if (candidate.filterExpression !== undefined && filterExpression === undefined) return
    ids.add(candidate.id)
    items.push({ id: candidate.id, name: candidate.name.trim(), columns: { order: [...order] as string[], visibility: visibility as Record<string, boolean>, widths: widths as Record<string, number> }, filters: candidate.filters, ...(filterExpression ? { filterExpression } : {}), sorting: candidate.sorting as { id: string; desc: boolean } })
  }
  const activeId = raw.activeId
  const defaultId = raw.defaultId
  if (activeId !== undefined && (typeof activeId !== 'string' || !ids.has(activeId))) return
  if (defaultId !== undefined && (typeof defaultId !== 'string' || !ids.has(defaultId))) return
  return { version: 1, items, ...(typeof activeId === 'string' ? { activeId } : {}), ...(typeof defaultId === 'string' ? { defaultId } : {}) }
}
export function isTableIdentity(value: string): boolean { return tableIdPattern.test(value) && value.length <= 115 }
