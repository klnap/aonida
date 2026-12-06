CREATE TABLE content_outbox_event (
  id uuid PRIMARY KEY,
  event jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE TABLE content_outbox_delivery (
  event_id uuid NOT NULL REFERENCES content_outbox_event(id) ON DELETE CASCADE,
  target text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'skipped', 'rejected', 'exhausted')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  last_outcome text,
  finished_at timestamptz,
  PRIMARY KEY (event_id, target)
);
--> statement-breakpoint
CREATE INDEX content_outbox_pending ON content_outbox_delivery (available_at, event_id, target) WHERE status = 'pending';
--> statement-breakpoint
CREATE INDEX content_outbox_event_created ON content_outbox_event (created_at, id);
