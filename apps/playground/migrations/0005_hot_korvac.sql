ALTER TABLE "articles_revisions" ADD COLUMN "operation_id" text;--> statement-breakpoint
ALTER TABLE "categories_revisions" ADD COLUMN "operation_id" text;--> statement-breakpoint
ALTER TABLE "settings_revisions" ADD COLUMN "operation_id" text;