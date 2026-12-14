import { sql } from 'aonida/database/postgres/orm/sql'

export const commentLocales = sql`SELECT anchor ->> 'locale' AS locale FROM aonida_comments.editorial_comment_threads WHERE jsonb_typeof(anchor) = 'object' AND anchor ? 'locale'`
export const commentLocaleUsage = (locale: string) => sql`SELECT 1 FROM aonida_comments.editorial_comment_threads WHERE anchor ->> 'locale' = ${locale} LIMIT 1`
export const commentModelLocaleUsage = (model: string, locale: string) =>
  sql`SELECT 1 FROM aonida_comments.editorial_comment_threads WHERE model = ${model} AND anchor ->> 'locale' = ${locale} LIMIT 1`
