CREATE TABLE "articles_published" (
	"id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"published_at" timestamp with time zone,
	"featured" boolean DEFAULT false,
	"category" text,
	"seo_canonical_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "articles_locales_published" (
	"id" text PRIMARY KEY NOT NULL,
	"published_at" timestamp with time zone,
	"parent_id" text NOT NULL,
	"locale" text NOT NULL,
	"title" text,
	"slug" text,
	"excerpt" text,
	"content" text,
	"seo_meta_title" text,
	"links" jsonb,
	"layout" jsonb,
	"subtitle" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_articles_locales_published_parent_locale" UNIQUE("parent_id","locale"),
	CONSTRAINT "uq_articles_locales_published_slug" UNIQUE("locale","slug")
);
--> statement-breakpoint
CREATE TABLE "articles_published_related_articles_relations" (
	"source_id" text NOT NULL,
	"target_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "pk_articles_published_related_articles_relations" PRIMARY KEY("source_id","target_id"),
	CONSTRAINT "uq_articles_published_related_articles_relations_position" UNIQUE("source_id","position")
);
--> statement-breakpoint
CREATE TABLE "articles_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"status" text DEFAULT 'historical' NOT NULL,
	"base_version" integer,
	"locale" text,
	"operation" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories_published" (
	"id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"published_at" timestamp with time zone,
	"code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories_locales_published" (
	"id" text PRIMARY KEY NOT NULL,
	"published_at" timestamp with time zone,
	"parent_id" text NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_categories_locales_published_parent_locale" UNIQUE("parent_id","locale")
);
--> statement-breakpoint
CREATE TABLE "categories_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"status" text DEFAULT 'historical' NOT NULL,
	"base_version" integer,
	"locale" text,
	"operation" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings_published" (
	"id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"published_at" timestamp with time zone,
	"singleton_key" smallint DEFAULT 1 NOT NULL,
	"site_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_settings_published_singleton" UNIQUE("singleton_key"),
	CONSTRAINT "ck_settings_published_singleton" CHECK ("settings_published"."singleton_key" = 1)
);
--> statement-breakpoint
CREATE TABLE "settings_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"status" text DEFAULT 'historical' NOT NULL,
	"base_version" integer,
	"locale" text,
	"operation" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "articles_locales" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "categories_locales" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "articles_published" ADD CONSTRAINT "articles_published_category_categories_id_fk" FOREIGN KEY ("category") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_locales_published" ADD CONSTRAINT "articles_locales_published_parent_id_articles_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_published_related_articles_relations" ADD CONSTRAINT "articles_published_related_articles_relations_source_id_articles_published_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."articles_published"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_published_related_articles_relations" ADD CONSTRAINT "articles_published_related_articles_relations_target_id_articles_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_revisions" ADD CONSTRAINT "articles_revisions_document_id_articles_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories_locales_published" ADD CONSTRAINT "categories_locales_published_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories_revisions" ADD CONSTRAINT "categories_revisions_document_id_categories_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings_revisions" ADD CONSTRAINT "settings_revisions_document_id_settings_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."settings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_articles_published_category" ON "articles_published" USING btree ("category");--> statement-breakpoint
CREATE INDEX "ix_articles_published_related_articles_relations_target" ON "articles_published_related_articles_relations" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "ix_articles_revisions_document_created" ON "articles_revisions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_categories_revisions_document_created" ON "categories_revisions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_settings_revisions_document_created" ON "settings_revisions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX uq_articles_revisions_draft ON articles_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_articles_revisions_draft_locale ON articles_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_categories_revisions_draft ON categories_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_categories_revisions_draft_locale ON categories_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_settings_revisions_draft ON settings_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_settings_revisions_draft_locale ON settings_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;
