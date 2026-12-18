-- The Playground model "settings" collided with the built-in Dashboard route /dashboard/settings.
-- Rename its storage in place so existing data is kept.
ALTER TABLE "settings" RENAME TO "site_settings";--> statement-breakpoint
ALTER TABLE "settings_published" RENAME TO "site_settings_published";--> statement-breakpoint
ALTER TABLE "settings_revisions" RENAME TO "site_settings_revisions";--> statement-breakpoint
ALTER TABLE "site_settings" RENAME CONSTRAINT "settings_pkey" TO "site_settings_pkey";--> statement-breakpoint
ALTER TABLE "site_settings" RENAME CONSTRAINT "uq_settings_singleton" TO "uq_site_settings_singleton";--> statement-breakpoint
ALTER TABLE "site_settings" RENAME CONSTRAINT "ck_settings_singleton" TO "ck_site_settings_singleton";--> statement-breakpoint
ALTER TABLE "site_settings_published" RENAME CONSTRAINT "settings_published_pkey" TO "site_settings_published_pkey";--> statement-breakpoint
ALTER TABLE "site_settings_published" RENAME CONSTRAINT "uq_settings_published_singleton" TO "uq_site_settings_published_singleton";--> statement-breakpoint
ALTER TABLE "site_settings_published" RENAME CONSTRAINT "ck_settings_published_singleton" TO "ck_site_settings_published_singleton";--> statement-breakpoint
ALTER TABLE "site_settings_revisions" RENAME CONSTRAINT "settings_revisions_pkey" TO "site_settings_revisions_pkey";--> statement-breakpoint
ALTER TABLE "site_settings_revisions" RENAME CONSTRAINT "settings_revisions_document_id_settings_id_fk" TO "site_settings_revisions_document_id_site_settings_id_fk";--> statement-breakpoint
ALTER INDEX "uq_settings_revisions_draft" RENAME TO "uq_site_settings_revisions_draft";--> statement-breakpoint
ALTER INDEX "uq_settings_revisions_draft_locale" RENAME TO "uq_site_settings_revisions_draft_locale";--> statement-breakpoint
ALTER INDEX "ix_settings_revisions_document_created" RENAME TO "ix_site_settings_revisions_document_created";
