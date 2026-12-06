CREATE TABLE "operation_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"operation_id" text NOT NULL,
	"correlation_id" text NOT NULL,
	"action" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"source" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_model" text,
	"resource_id" text NOT NULL,
	"locale" text,
	"scope" text,
	"version_before" integer,
	"version_after" integer,
	"changed_fields" text[] DEFAULT '{}' NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision_references" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ix_operation_logs_resource_created" ON "operation_logs" USING btree ("resource_type","resource_model","resource_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ix_operation_logs_action_created" ON "operation_logs" USING btree ("action","created_at","id");--> statement-breakpoint
CREATE INDEX "ix_operation_logs_operation" ON "operation_logs" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "ix_operation_logs_correlation" ON "operation_logs" USING btree ("correlation_id");