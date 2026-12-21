import { sql } from 'aonida/database/postgres/orm/sql'

export const trashedDocuments = sql`(SELECT model, document_id FROM public.content_trash)`
