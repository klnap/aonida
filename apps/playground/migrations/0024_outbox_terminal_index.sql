-- Supports bounded inspection of terminal deliveries (rejected or exhausted) by the operational endpoints.
CREATE INDEX IF NOT EXISTS content_outbox_terminal ON content_outbox_delivery (finished_at DESC, event_id, target) WHERE status IN ('rejected', 'exhausted');
