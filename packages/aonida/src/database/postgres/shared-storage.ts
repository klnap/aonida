import { sql, type Database } from './orm/index.js'

export const nativeHistory = (id: string) => 'mikro_orm_migrations_native_' + id

// A table move includes its indexes and owned sequences. Their names are
// schema-wide, even when the corresponding constraint is local to a table.
export async function moveHistory(db: Database, schema: string, name: string) {
  const table = sql.identifier(schema, 'mikro_orm_migrations')
  const indexes = await db.execute(sql`SELECT i.relname FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid
    WHERE x.indrelid=to_regclass(${schema + '.mikro_orm_migrations'}) ORDER BY i.relname`)
  for (const [index, row] of indexes.entries())
    await db.execute(sql`ALTER INDEX ${sql.identifier(schema, row.relname)} RENAME TO ${sql.identifier(name + '_i' + index)}`)
  const [seq] = await db.execute(sql`SELECT relname FROM pg_class WHERE oid=pg_get_serial_sequence(${schema + '.mikro_orm_migrations'},'id')::regclass`)
  if (seq) await db.execute(sql`ALTER SEQUENCE ${sql.identifier(schema, seq.relname)} RENAME TO ${sql.identifier(name + '_seq')}`)
  await db.execute(sql`ALTER TABLE ${table} RENAME TO ${sql.identifier(name)}`)
  await db.execute(sql`ALTER TABLE ${sql.identifier(schema, name)} SET SCHEMA public`)
}

export async function moveTable(db: Database, schema: string, table: string, name = table) {
  const source = sql.identifier(schema, table)
  const [check] = await db.execute(sql`SELECT EXISTS (SELECT FROM pg_depend
    WHERE classid='pg_class'::regclass AND objid=to_regclass(${schema + '."' + table + '"'}) AND deptype='e') AS extension`)
  if (check.extension) throw Error('Cannot move extension table ' + table)
  if (name !== table) {
    // Both Search and Cache historically used sources_pkey. A table
    // rename alone leaves the original index and constraint names intact.
    const indexes = await db.execute(sql`SELECT i.relname FROM pg_class i JOIN pg_index x ON x.indexrelid=i.oid
      WHERE x.indrelid=to_regclass(${schema + '.' + table})`)
    for (const index of indexes) if (index.relname.startsWith(table + '_'))
      await db.execute(sql`ALTER INDEX ${sql.identifier(schema, index.relname)}
        RENAME TO ${sql.identifier(name + index.relname.slice(table.length))}`)
    await db.execute(sql`ALTER TABLE ${source} RENAME TO ${sql.identifier(name)}`)
  }
  await db.execute(sql`ALTER TABLE ${sql.identifier(schema, name)} SET SCHEMA public`)
}

export async function moveProviders(db: Database) {
  for (const [schema, prefix, tables] of [
    ['aonida_cache', 'aonida_cache_', ['versions', 'sources', 'history', 'results']],
    ['tbd_search', 'aonida_search_', ['entries', 'state', 'sources']],
  ] as const) {
    const installed = await db.execute(sql`SELECT relname, relpersistence,
      ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped) AS columns
      FROM pg_class c WHERE relnamespace=to_regnamespace(${schema})
      AND relname IN (${sql.join(tables)}) AND relkind='r'`)
    if (!installed.length) continue
    const cache = schema === 'aonida_cache'
    const expected: Record<string, string> = cache ? {
      results: 'namespace slot key payload expires', sources: 'model relation handler layout',
      versions: 'model slot token', history: 'singleton epoch',
    } : {
      entries: 'model stage document_id locale field kind normalized tokens',
      state: 'singleton fingerprint trigram_schema unaccent_schema ready', sources: 'source handler cursor done',
    }
    for (const row of installed) if (expected[row.relname]!.split(' ').some(name => !row.columns.includes(name))
        || row.relname === 'results' && row.relpersistence !== 'u')
      throw Error('Review unexpected provider object ' + schema + '.' + row.relname)
    const routines = await db.execute(sql`SELECT p.oid, proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p WHERE pronamespace=to_regnamespace(${schema}) AND prokind='f' AND NOT prosecdef
        AND NOT EXISTS (SELECT FROM pg_depend WHERE classid='pg_proc'::regclass AND objid=p.oid AND deptype='e')`)
    if (!(cache && installed.length === 1 && installed[0].relname === 'results') &&
        !routines.some(row => row.proname === (cache ? 'advance' : 'on_change')))
      throw Error('Review conflicting provider storage in ' + schema)
    for (const row of installed) await moveTable(db, schema, row.relname, prefix + row.relname)
    for (const { oid, proname, args } of routines) {
      if (!(cache ? /^advance$/ : /^(environment|normalize|language|prose|on_change|sync_media_objects|sync_[a-f0-9]{40})$/).test(proname)) continue
      const signature = sql.raw('(' + args + ')')
      await db.execute(sql`ALTER FUNCTION ${sql.identifier(schema, proname)}${signature} RENAME TO ${sql.identifier(prefix + proname)}`)
      await db.execute(sql`ALTER FUNCTION ${sql.identifier(schema, prefix + proname)}${signature} SET SCHEMA public`)
      await rebind(db, oid)
    }
  }
  const projections = await db.execute(sql`SELECT DISTINCT p.oid FROM pg_proc p
    JOIN pg_trigger t ON t.tgfoid=p.oid JOIN pg_class c ON c.oid=t.tgrelid
    WHERE p.pronamespace='public'::regnamespace AND NOT p.prosecdef AND
    ((t.tgname IN ('write_record','insert_link','unlink_record') AND p.prosrc LIKE '%aonida_media.media_reference%')
     OR (t.tgname='tbd_search_sync' AND p.prosrc LIKE '%tbd_search%'))`)
  for (const row of projections) await rebind(db, row.oid)
}

export async function rebind(db: Database, oid: number, schema?: string) {
  const [row] = await db.execute(sql`SELECT pg_get_functiondef(${oid}::oid) AS definition`)
  let definition = String(row.definition)
    .replaceAll('aonida_media.media_reference', 'public.media_reference')
    .replaceAll('aonida_cache.', 'public.aonida_cache_')
  if (String(row.definition).includes('public.aonida_search_')) definition = definition
    .replace(/\bentries\./g, 'aonida_search_entries.')
    .replaceAll('"tbd_search"."', '"public"."aonida_search_')
    .replaceAll("'tbd_search', TG_ARGV[0]", "'public', 'aonida_search_' || TG_ARGV[0]")
  if (schema) definition = definition.replaceAll('"' + schema + '".', '"public".').replaceAll(schema + '.', 'public.')
  if (definition !== row.definition) await db.execute(sql.raw(definition))
}
