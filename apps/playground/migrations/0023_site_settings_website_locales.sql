ALTER TABLE "site_settings" ADD COLUMN "website_locales" text;--> statement-breakpoint
ALTER TABLE "site_settings" ADD COLUMN "default_website_locale" text;--> statement-breakpoint
ALTER TABLE "site_settings_published" ADD COLUMN "website_locales" text;--> statement-breakpoint
ALTER TABLE "site_settings_published" ADD COLUMN "default_website_locale" text;