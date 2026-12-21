import { sql } from 'aonida/database/postgres/orm/sql'

export const publicAssets = sql`(SELECT model, id, storage, object_key, file FROM public.media
  WHERE state = 'ready' AND file IS NOT NULL)`
