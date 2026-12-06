-- Better Auth 1.7.29 API key plugin schema (hashed keys, expiry, per-key rate limit), derived from the library's own
-- migration compiler and qualified with the "auth" schema. Permissions and the model/locale restrictions of a machine
-- credential live only in this table ("permissions" and "metadata"); there is no second store.
CREATE TABLE auth."apikey" ("id" text NOT NULL PRIMARY KEY, "configId" text NOT NULL, "name" text, "start" text, "referenceId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE, "prefix" text, "key" text NOT NULL, "refillInterval" integer, "refillAmount" integer, "lastRefillAt" timestamptz, "enabled" boolean, "rateLimitEnabled" boolean, "rateLimitTimeWindow" integer, "rateLimitMax" integer, "requestCount" integer, "remaining" integer, "lastRequest" timestamptz, "expiresAt" timestamptz, "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL, "permissions" text, "metadata" text);
--> statement-breakpoint
CREATE INDEX "apikey_configId_idx" ON auth."apikey" ("configId");
--> statement-breakpoint
CREATE INDEX "apikey_referenceId_idx" ON auth."apikey" ("referenceId");
--> statement-breakpoint
-- The stored value is the key's hash; it is unique so a lookup by hash is exact.
CREATE UNIQUE INDEX "apikey_key_idx" ON auth."apikey" ("key");
