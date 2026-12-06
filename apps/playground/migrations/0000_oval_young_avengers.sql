CREATE TABLE "articles" (
	"id" text PRIMARY KEY NOT NULL,
	"featured" boolean DEFAULT false,
	"category" text,
	"seo_canonical_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "articles_locales" (
	"id" text PRIMARY KEY NOT NULL,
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
	CONSTRAINT "uq_articles_locales_parent_locale" UNIQUE("parent_id","locale"),
	CONSTRAINT "uq_articles_locales_slug" UNIQUE("locale","slug")
);
--> statement-breakpoint
CREATE TABLE "articles_related_articles_relations" (
	"source_id" text NOT NULL,
	"target_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "pk_articles_related_articles_relations" PRIMARY KEY("source_id","target_id"),
	CONSTRAINT "uq_articles_related_articles_relations_position" UNIQUE("source_id","position")
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories_locales" (
	"id" text PRIMARY KEY NOT NULL,
	"parent_id" text NOT NULL,
	"locale" text NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_categories_locales_parent_locale" UNIQUE("parent_id","locale")
);
--> statement-breakpoint
CREATE TABLE "example_records" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" text PRIMARY KEY NOT NULL,
	"singleton_key" smallint DEFAULT 1 NOT NULL,
	"site_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_settings_singleton" UNIQUE("singleton_key"),
	CONSTRAINT "ck_settings_singleton" CHECK ("settings"."singleton_key" = 1)
);
--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_category_categories_id_fk" FOREIGN KEY ("category") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_locales" ADD CONSTRAINT "articles_locales_parent_id_articles_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_related_articles_relations" ADD CONSTRAINT "articles_related_articles_relations_source_id_articles_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles_related_articles_relations" ADD CONSTRAINT "articles_related_articles_relations_target_id_articles_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories_locales" ADD CONSTRAINT "categories_locales_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_articles_category" ON "articles" USING btree ("category");--> statement-breakpoint
CREATE INDEX "ix_articles_related_articles_relations_target" ON "articles_related_articles_relations" USING btree ("target_id");