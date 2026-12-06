ALTER TABLE "editorial_comments"
  ADD COLUMN "reply_to_comment_id" text;
--> statement-breakpoint
ALTER TABLE "editorial_comments"
  ADD CONSTRAINT "ck_comment_reply_target_root" CHECK (NOT "is_root" OR "reply_to_comment_id" IS NULL);
