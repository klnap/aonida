import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'

export async function registeredLocales(executor: Executor): Promise<string[]> {
  const rows = await executor.execute(sql`SELECT code FROM aonida_localization.cms_content_locales ORDER BY code`) as Record<string, unknown>[]
  return rows.map(row => String(row.code))
}

export async function resolveDisplayLocale(executor: Executor, requestedLocale?: string): Promise<string> {
  if (requestedLocale) return requestedLocale
  const [row] = await executor.execute(sql`SELECT default_locale FROM aonida_localization.cms_project_settings WHERE id = 1`) as Record<string, unknown>[]
  return typeof row?.default_locale === 'string' ? row.default_locale : ''
}
