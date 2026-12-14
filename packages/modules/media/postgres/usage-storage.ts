/** SQL fragments for a declared Media field. Revision snapshots remain immutable. */
export function mediaUsageStorage(options: {
  read?: string | undefined
  model: string; field: string; published: boolean; localized: boolean; many: boolean
  target: string; column: string; source: string; upload: string; scalar: boolean
}) {
  const { model, field, published, localized, many, target, column, source, upload, scalar } = options
  const scope = published ? "'published'" : "'working'"
  const predicate = `owner_model=${model} AND scope=${scope} AND field=${field}`
  const owner = (row: string) => localized ? row + '.parent_id' : row + '.id'
  const locale = (row: string) => localized ? row + '.locale' : "''"
  const input = (row: string) => many ? `${row}.${column}` : `jsonb_build_array(${row}.${column})`
  const item = many ? "item->'asset'" : 'item'
  const asset = scalar ? 'item #>> \'{}\'' : `${item}->>'assetId'`
  const path = many ? `${field} || '[' || (item->>'id') || '].asset'` : field
  const rows = (row: string) => `jsonb_array_elements(${input(row)}) WITH ORDINALITY AS u(item,ord)`
  const insert = (row: string, from = '') => `INSERT INTO aonida_media.media_reference
    (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path,field,position,usage)
    SELECT ${target},${asset},${model},${owner(row)},${scope},${row}.id,${locale(row)},${path},${field},ord-1,
      ${scalar ? "'{}'::jsonb" : many ? "item #- '{asset,assetId}' #- '{asset,model}'" : "item - 'assetId' - 'model'"}
    FROM ${from}${rows(row)} WHERE ${row}.${column} IS NOT NULL
    ON CONFLICT (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path)
    DO UPDATE SET field=EXCLUDED.field, position=EXCLUDED.position, usage=EXCLUDED.usage`
  const identity = "jsonb_build_object('assetId',asset_id,'model',asset_model)"
  const projected = many
    ? `COALESCE(jsonb_agg(jsonb_set(usage,'{asset}',(usage->'asset') || ${identity}) ORDER BY position), '[]'::jsonb)`
    : scalar ? 'asset_id' : `usage || ${identity}`
  // Owner views call a local, invoker-rights projection. Media keeps the only
  // writable rows and the view has no physical dependency on another schema.
  const read = options.read
  return {
    projection: read ? `${read}(r.id,${locale('r')})` : `(SELECT ${projected} FROM aonida_media.media_reference WHERE ${predicate} AND record_id=r.id AND locale=${locale('r')})`,
    migrate: [
      `DO $verify$ BEGIN ${read || !upload.startsWith('"public".') ? 'IF NOT EXISTS (SELECT 1 FROM ' + source + ') THEN RETURN; END IF; ' : ''}IF EXISTS (SELECT 1 FROM ${source} s, ${rows('s')} WHERE s.${column} IS NOT NULL AND (
        ${scalar ? '' : `${item}->>'model' IS DISTINCT FROM ${target} OR`}
        NOT EXISTS (SELECT 1 FROM ${upload} t JOIN aonida_media.media m ON m.id=t.id AND m.model=${target} WHERE t.id=${asset})))
        THEN RAISE EXCEPTION 'Unresolved managed Media reference in ${source}.${column}'; END IF; END $verify$`,
      insert('s', source + ' s, '),
      ...(read ? [`CREATE FUNCTION ${read}(text,text) RETURNS ${scalar ? 'text' : 'jsonb'}
        LANGUAGE sql STABLE AS $read$ SELECT ${projected} FROM aonida_media.media_reference
        WHERE ${predicate} AND record_id=$1 AND locale=$2 $read$`] : []),
    ],
    write: `DELETE FROM aonida_media.media_reference WHERE ${predicate} AND record_id=NEW.id AND locale=${locale('NEW')};
      ${insert('NEW')};`,
    remove: `DELETE FROM aonida_media.media_reference WHERE ${predicate} AND record_id=OLD.id AND locale=${locale('OLD')};`,
  }
}

/** Older reference({ many: true }) declarations targeting an upload model use the same Media owner. */
export function mediaListStorage(options: {
  read?: string | undefined
  model: string; field: string; published: boolean; localized: boolean; target: string
  source: string; upload: string; view: string; insert: string
}) {
  const { model, field, target, source, upload, view, insert } = options
  const scope = options.published ? "'published'" : "'working'"
  const owner = options.localized ? 's.parent_id' : 's.id'
  const locale = options.localized ? 's.locale' : "''"
  const predicate = `owner_model=${model} AND scope=${scope} AND field=${field} AND asset_model=${target}`
  const copy = (row: string, from: string) => `INSERT INTO aonida_media.media_reference
    (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path,field,position,usage)
    SELECT ${target},${row}.target_id,${model},${owner},${scope},s.id,${locale},${field},${field},${row}.position,'{}'::jsonb
    FROM ${source} s ${from} WHERE s.id=${row}.source_id
    ON CONFLICT (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path)
    DO UPDATE SET field=EXCLUDED.field, position=EXCLUDED.position, usage=EXCLUDED.usage`
  const read = options.read
  const select = `SELECT record_id AS source_id,asset_id AS target_id,position FROM aonida_media.media_reference WHERE ${predicate}`
  return {
    projection: '',
    migrate: [
      `DO $verify$ BEGIN ${read || !upload.startsWith('"public".') ? 'IF NOT EXISTS (SELECT 1 FROM ' + view + ') THEN RETURN; END IF; ' : ''}IF EXISTS (SELECT 1 FROM ${view} link WHERE NOT EXISTS (SELECT 1 FROM ${source} s WHERE s.id=link.source_id)
        OR NOT EXISTS (SELECT 1 FROM ${upload} t JOIN aonida_media.media m ON m.id=t.id AND m.model=${target} WHERE t.id=link.target_id))
        THEN RAISE EXCEPTION 'Unresolved managed Media reference in ${view}'; END IF; END $verify$`,
      copy('link', ', ' + view + ' link'),
      `DROP TABLE ${view}`,
      ...(read ? [`CREATE FUNCTION ${read}() RETURNS TABLE(source_id text, target_id text, "position" integer)
        LANGUAGE sql STABLE AS $read$ ${select} $read$`] : []),
      `CREATE VIEW ${view} AS ${read ? 'SELECT * FROM ' + read + '()' : select}`,
      `CREATE FUNCTION ${insert}() RETURNS trigger LANGUAGE plpgsql AS $write$ BEGIN${read ? ` IF TG_OP='DELETE' THEN DELETE FROM aonida_media.media_reference WHERE ${predicate}
          AND record_id=OLD.source_id AND asset_id=OLD.target_id AND position=OLD.position; RETURN OLD; END IF;` : ''}
        ${copy('NEW', '')}; IF NOT FOUND THEN RAISE EXCEPTION 'Missing Media reference owner'; END IF;
        RETURN NEW; END $write$`,
      `CREATE TRIGGER insert_link INSTEAD OF INSERT${read ? ' OR DELETE' : ''} ON ${view} FOR EACH ROW EXECUTE FUNCTION ${insert}()`,
    ],
    write: '',
    remove: `DELETE FROM aonida_media.media_reference WHERE ${predicate} AND record_id=OLD.id;`,
  }
}
