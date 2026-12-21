import { sql } from 'aonida/database/postgres/orm/sql'

export const mediaLocales = sql`SELECT locale FROM public.media_reference WHERE locale <> ''`
export const mediaLocaleUsage = (locale: string) => sql`SELECT 1 FROM public.media_reference WHERE locale = ${locale} LIMIT 1`
export const mediaModelLocaleUsage = (model: string, locale: string) =>
  sql`SELECT 1 FROM public.media_reference WHERE owner_model = ${model} AND locale = ${locale} LIMIT 1`
