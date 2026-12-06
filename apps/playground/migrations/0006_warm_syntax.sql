CREATE UNIQUE INDEX IF NOT EXISTS "ux_operation_logs_idempotent" ON "operation_logs" USING btree ("operation_id", "action", "resource_type", COALESCE("resource_model", ''), "resource_id");
