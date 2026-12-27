import { Migration } from 'aonida/database/postgres'

// Preserve the media projection, grants and existing locale/slug uniqueness.
// Existing records acquire their computed heading on the next write.
export class Migration20261224090000_article_fields extends Migration {
  override up(): void {
    this.addSql(`ALTER TABLE public.articles_locales_records
      ADD COLUMN heading text, ADD COLUMN type text DEFAULT 'news',
      ADD COLUMN event_date timestamp with time zone, ADD COLUMN format text`)
    this.addSql(`CREATE OR REPLACE VIEW "public"."articles_locales" AS SELECT r."id", r."published_at", r."parent_id", r."locale", r."title", r."slug", r."excerpt", r."content", r."rich_content", (SELECT usage || jsonb_build_object('assetId',asset_id,'model',asset_model) FROM public.media_reference WHERE owner_model='articles' AND scope='published' AND field='illustration' AND record_id=r.id AND locale=r.locale) AS "illustration", r."seo_meta_title", r."links", r."layout", r."subtitle", r."module_table", r."created_at", r."updated_at", r.heading, r.type, r.event_date, r.format FROM "public"."articles_locales_records" r;`)
    this.addSql(`ALTER VIEW public.articles_locales ALTER COLUMN type SET DEFAULT 'news'`)
    this.addSql(`CREATE OR REPLACE FUNCTION "public"."articles_locales_write"() RETURNS trigger LANGUAGE plpgsql AS $write$ BEGIN
          IF TG_OP='INSERT' THEN INSERT INTO "public"."articles_locales_records" ("id","published_at","parent_id","locale","title","slug","excerpt","content","rich_content","seo_meta_title","links","layout","subtitle","module_table","created_at","updated_at",heading,type,event_date,format) VALUES (NEW."id",NEW."published_at",NEW."parent_id",NEW."locale",NEW."title",NEW."slug",NEW."excerpt",NEW."content",NEW."rich_content",NEW."seo_meta_title",NEW."links",NEW."layout",NEW."subtitle",NEW."module_table",NEW."created_at",NEW."updated_at",NEW.heading,NEW.type,NEW.event_date,NEW.format);
          ELSE UPDATE "public"."articles_locales_records" SET heading=NEW.heading,type=NEW.type,event_date=NEW.event_date,format=NEW.format,"published_at"=NEW."published_at","parent_id"=NEW."parent_id","locale"=NEW."locale","title"=NEW."title","slug"=NEW."slug","excerpt"=NEW."excerpt","content"=NEW."content","rich_content"=NEW."rich_content","seo_meta_title"=NEW."seo_meta_title","links"=NEW."links","layout"=NEW."layout","subtitle"=NEW."subtitle","module_table"=NEW."module_table","created_at"=NEW."created_at","updated_at"=NEW."updated_at"
            WHERE id=OLD.id AND updated_at=OLD.updated_at;
            IF NOT FOUND THEN RAISE EXCEPTION 'Concurrent document modification' USING ERRCODE='40001'; END IF;
          END IF;
          DELETE FROM public.media_reference WHERE owner_model='articles' AND scope='published' AND field='illustration' AND record_id=NEW.id AND locale=NEW.locale;
      INSERT INTO public.media_reference
    (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path,field,position,usage)
    SELECT 'assets',item->>'assetId','articles',NEW.parent_id,'published',NEW.id,NEW.locale,'illustration','illustration',ord-1,
      item - 'assetId' - 'model'
    FROM jsonb_array_elements(jsonb_build_array(NEW."illustration")) WITH ORDINALITY AS u(item,ord) WHERE NEW."illustration" IS NOT NULL
    ON CONFLICT (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path)
    DO UPDATE SET field=EXCLUDED.field, position=EXCLUDED.position, usage=EXCLUDED.usage;
          RETURN NEW; END $write$;`)
    this.addSql(`COMMENT ON VIEW "public"."articles_locales" IS 'model-pair:788b9692733ca180e0b67b3ab30822ed133483fcdfb4e3efd9cd2769e920d64f';`)
  }
}
