import { Migration } from 'aonida/database/postgres'

// Frozen projection and trigger bodies from Migration20261218170338_reference_storage.
// Compare deparsed views on the same server so formatting and search paths agree.
const projection = `SELECT r.id, r.name, r.alt, r.framing,
  (SELECT asset_id FROM aonida_media.media_reference
   WHERE owner_model='assets' AND scope='working' AND field='poster'
     AND record_id=r.id AND locale='') AS poster,
  r.poster_framing, r.created_at, r.updated_at`

export class Migration20261220130000_parent_versions extends Migration {
  override up(): void {
    this.addSql(`LOCK TABLE public.assets, public.downloads, public.pages, public.example_records
      IN ACCESS EXCLUSIVE MODE`)
    this.addSql(
      `CREATE TEMP VIEW expected_assets_projection AS ${projection} FROM public.assets_records r`,
    )
    // Pin the original trigger functions by pg_proc.prosrc. tgtype 85 is row-level
    // INSTEAD OF INSERT/UPDATE, 9 is row-level AFTER DELETE.
    this.addSql(`DO $verify$
    DECLARE
      asset_view constant regclass := 'public.assets'::regclass;
      records constant regclass := 'public.assets_records'::regclass;
      writer constant regprocedure := 'public.assets_write()'::regprocedure;
      unlinker constant regprocedure := 'public.assets_unlink()'::regprocedure;
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_class v
        WHERE v.oid=asset_view AND v.relkind='v' AND v.reloptions IS NULL
          AND obj_description(v.oid,'pg_class')='model-pair:837f001e22c64d31d8f7e3950689b84a28b5ef2d0cba73c68e945c78291e64dc'
          AND pg_get_viewdef(v.oid)=pg_get_viewdef('pg_temp.expected_assets_projection'::regclass)
          AND (SELECT count(*) FROM pg_class c WHERE c.relowner=v.relowner AND c.relkind='r'
            AND NOT c.relhassubclass AND NOT c.relispartition
            AND EXISTS (SELECT FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid
              AND a.attnum=i.indkey[0] WHERE i.indrelid=c.oid AND i.indisprimary
              AND i.indnkeyatts=1 AND a.attname='id' AND a.atttypid='text'::regtype)
            AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0
              AND NOT a.attisdropped AND a.atttypid <> CASE
                WHEN a.attname IN ('created_at','updated_at') THEN 'timestamptz'::regtype
                WHEN a.attname IN ('framing','poster_framing') THEN 'jsonb'::regtype
                ELSE 'text'::regtype END)
            AND c.oid IN (records, 'public.downloads'::regclass, 'public.pages'::regclass, 'public.example_records'::regclass)
            AND (SELECT array_agg(a.attname::text ORDER BY a.attname COLLATE "C") FROM pg_attribute a
                 WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) =
              CASE c.relname
                WHEN 'assets_records' THEN ARRAY['alt','created_at','framing','id','name','poster_framing','updated_at']
                WHEN 'pages' THEN ARRAY['created_at','id','updated_at']
                ELSE ARRAY['created_at','id','name','updated_at']
              END)=4
          AND (SELECT count(*) FROM pg_proc p WHERE p.proowner=v.relowner
            AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
            AND NOT p.prosecdef AND p.proconfig IS NULL
            AND (p.oid, encode(sha256(convert_to(p.prosrc,'UTF8')), 'hex')) IN (
              (writer, 'e4e811eaa28583f688d8163e7110cbb0999e4106e397119e9d78bfef9a056c62'),
              (unlinker, '732a733e7c4c2253cf95baf97e60bfc6ff525309e4a4440ade9a35785a268bcd')
            ))=2
      ) OR EXISTS (
        SELECT FROM pg_rewrite WHERE ev_class=asset_view AND rulename<>'_RETURN'
      ) OR (SELECT count(*) FROM pg_trigger WHERE tgrelid=asset_view OR tgfoid IN (writer,unlinker))<>2
        OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=asset_view AND tgname='write_record'
          AND tgfoid=writer AND tgtype=85 AND tgenabled='O' AND tgqual IS NULL AND tgnargs=0)
        OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=records AND tgname='unlink_record'
          AND tgfoid=unlinker AND tgtype=9 AND tgenabled='O' AND tgqual IS NULL AND tgnargs=0)
      THEN RAISE EXCEPTION 'Review Playground assets ownership and projection before adding parent versions';
      END IF;
    END $verify$`)
    this.addSql('DROP VIEW IF EXISTS pg_temp.expected_assets_projection')

    for (const table of ['assets_records', 'downloads', 'pages', 'example_records']) {
      this.addSql(`ALTER TABLE public.${table} ADD COLUMN version integer NOT NULL DEFAULT 1`)
    }

    // Append to keep existing column positions, view identity, grants and dependent views.
    this.addSql(
      `CREATE OR REPLACE VIEW public.assets AS ${projection}, r.version FROM public.assets_records r`,
    )
    this.addSql('ALTER VIEW public.assets ALTER COLUMN version SET DEFAULT 1')
    // Use the versioned generator's exact write body, preserving the function OID and ACL.
    this.addSql(`CREATE OR REPLACE FUNCTION public.assets_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$ BEGIN
          IF TG_OP='INSERT' THEN INSERT INTO "public"."assets_records" ("id","version","name","alt","framing","poster_framing","created_at","updated_at") VALUES (NEW."id",NEW."version",NEW."name",NEW."alt",NEW."framing",NEW."poster_framing",NEW."created_at",NEW."updated_at");
          ELSE UPDATE "public"."assets_records" SET "version"=NEW."version","name"=NEW."name","alt"=NEW."alt","framing"=NEW."framing","poster_framing"=NEW."poster_framing","created_at"=NEW."created_at","updated_at"=NEW."updated_at"
            WHERE id=OLD.id AND updated_at=OLD.updated_at AND version=OLD.version;
            IF NOT FOUND THEN RAISE EXCEPTION 'Concurrent document modification' USING ERRCODE='40001'; END IF;
          END IF;
          DELETE FROM aonida_media.media_reference WHERE owner_model='assets' AND scope='working' AND field='poster' AND record_id=NEW.id AND locale='';
      INSERT INTO aonida_media.media_reference
    (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path,field,position,usage)
    SELECT 'assets',item #>> '{}','assets',NEW.id,'working',NEW.id,'','poster','poster',ord-1,
      '{}'::jsonb
    FROM jsonb_array_elements(jsonb_build_array(NEW."poster")) WITH ORDINALITY AS u(item,ord) WHERE NEW."poster" IS NOT NULL
    ON CONFLICT (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path)
    DO UPDATE SET field=EXCLUDED.field, position=EXCLUDED.position, usage=EXCLUDED.usage;
          RETURN NEW; END $function$`)
    this.addSql(
      `COMMENT ON VIEW public.assets IS 'model-pair:67aef3984d1590db886a19c04a78502ab1b48a178656c36456b880fd588e1ac5'`,
    )
  }
}
