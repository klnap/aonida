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
ALTER TABLE "articles_revisions" ADD CONSTRAINT "articles_revisions_document_id_articles_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories_revisions" ADD CONSTRAINT "categories_revisions_document_id_categories_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings_revisions" ADD CONSTRAINT "settings_revisions_document_id_settings_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."settings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_articles_revisions_document_created" ON "articles_revisions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_categories_revisions_document_created" ON "categories_revisions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_settings_revisions_document_created" ON "settings_revisions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX uq_articles_revisions_draft ON articles_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_articles_revisions_draft_locale ON articles_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_categories_revisions_draft ON categories_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_categories_revisions_draft_locale ON categories_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_settings_revisions_draft ON settings_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX uq_settings_revisions_draft_locale ON settings_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;
