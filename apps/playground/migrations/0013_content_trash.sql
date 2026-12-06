CREATE TABLE "content_trash" (
  "model" text NOT NULL,
  "document_id" text NOT NULL,
  "trashed_at" timestamp with time zone NOT NULL,
  "actor_id" text,
  CONSTRAINT "content_trash_model_document_id_pk" PRIMARY KEY ("model", "document_id")
);
