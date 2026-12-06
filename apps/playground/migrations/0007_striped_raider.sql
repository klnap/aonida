ALTER TABLE "articles_locales" ADD COLUMN "rich_content" jsonb;--> statement-breakpoint
ALTER TABLE "articles_locales_published" ADD COLUMN "rich_content" jsonb;