CREATE TABLE "editorial_comment_threads" (
  "id" text PRIMARY KEY NOT NULL,
  "model" text NOT NULL,
  "document_id" text NOT NULL,
  "anchor_key" text NOT NULL,
  "anchor" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "resolved_at" timestamp with time zone,
  "resolved_by" jsonb,
  "version" integer DEFAULT 1 NOT NULL,
  CONSTRAINT "ck_comment_resolution" CHECK (("resolved_at" IS NULL) = ("resolved_by" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "ix_comment_threads_document" ON "editorial_comment_threads" ("model", "document_id", "created_at", "id");
--> statement-breakpoint
CREATE TABLE "editorial_comments" (
  "id" text PRIMARY KEY NOT NULL,
  "thread_id" text NOT NULL,
  "is_root" boolean NOT NULL,
  "author" jsonb NOT NULL,
  "content" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "edited_at" timestamp with time zone,
  "version" integer DEFAULT 1 NOT NULL,
  CONSTRAINT "editorial_comments_thread_id_editorial_comment_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "editorial_comment_threads" ("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_comment_thread_root" ON "editorial_comments" ("thread_id") WHERE "is_root";
--> statement-breakpoint
CREATE INDEX "ix_comment_thread_replies" ON "editorial_comments" ("thread_id", "created_at", "id");
