ALTER TABLE "assets" ADD COLUMN "alt" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "framing" jsonb DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "poster" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "poster_framing" jsonb DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_poster_assets_id_fk" FOREIGN KEY ("poster") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_assets_poster" ON "assets" USING btree ("poster");