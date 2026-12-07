-- Dashboard layout customization. A row with a user is that administrator's personal layout; a row without one is the
-- project default shared by every administrator. Rows record placement only (zones, order, visibility), never content.
-- Personal rows cascade with the user. The project default carries a revision for optimistic concurrency.
CREATE TABLE auth.layout_preference (
  scope text NOT NULL CHECK (scope ~ '^[a-z][a-z0-9]*([.-][a-z0-9]+)*$' AND length(scope) <= 120),
  "userId" text REFERENCES auth."user" ("id") ON DELETE CASCADE,
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 16384),
  revision integer NOT NULL DEFAULT 1,
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedBy" text NOT NULL
);
CREATE UNIQUE INDEX layout_preference_personal ON auth.layout_preference (scope, "userId") WHERE "userId" IS NOT NULL;
CREATE UNIQUE INDEX layout_preference_project ON auth.layout_preference (scope) WHERE "userId" IS NULL;
