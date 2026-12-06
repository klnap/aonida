CREATE TABLE "media_index_state" (
	"id" text PRIMARY KEY NOT NULL,
	"schema" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_objects" (
	"model" text NOT NULL,
	"id" text NOT NULL,
	"storage" text NOT NULL,
	"state" text NOT NULL,
	"kind" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "media_objects_model_id_pk" PRIMARY KEY("model","id")
);
--> statement-breakpoint
CREATE TABLE "media_references" (
	"asset_model" text NOT NULL,
	"asset_id" text NOT NULL,
	"owner_model" text NOT NULL,
	"owner_id" text NOT NULL,
	"scope" text NOT NULL,
	"record_id" text NOT NULL,
	"locale" text NOT NULL,
	"path" text NOT NULL,
	CONSTRAINT "media_references_asset_model_asset_id_owner_model_owner_id_scope_record_id_locale_path_pk" PRIMARY KEY("asset_model","asset_id","owner_model","owner_id","scope","record_id","locale","path")
);
--> statement-breakpoint
ALTER TABLE "articles_locales" ADD COLUMN "illustration" jsonb;--> statement-breakpoint
ALTER TABLE "articles_locales_published" ADD COLUMN "illustration" jsonb;--> statement-breakpoint
CREATE INDEX "ix_media_references_owner" ON "media_references" USING btree ("owner_model","owner_id","scope");