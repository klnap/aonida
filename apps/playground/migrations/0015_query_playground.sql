CREATE TABLE query_playground_library (
  actor text PRIMARY KEY CHECK (char_length(actor) BETWEEN 1 AND 128),
  library jsonb NOT NULL DEFAULT '{"presets":[],"groups":[]}'::jsonb,
  CONSTRAINT query_playground_library_size CHECK (octet_length(library::text) <= 1800000)
);
--> statement-breakpoint
CREATE TABLE query_playground_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL DEFAULT gen_random_uuid()
);
--> statement-breakpoint
INSERT INTO query_playground_installation DEFAULT VALUES;
