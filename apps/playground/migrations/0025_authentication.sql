-- Better Auth 1.7.29 schema for email and password, database sessions, password recovery and database-backed
-- rate limiting, derived from the library's own migration compiler and qualified with the dedicated "auth" schema.
-- The CMS application owns this migration; the runtime never applies it.
CREATE SCHEMA IF NOT EXISTS auth;
--> statement-breakpoint
CREATE TABLE auth."user" ("id" text NOT NULL PRIMARY KEY, "name" text NOT NULL, "email" text NOT NULL UNIQUE, "emailVerified" boolean NOT NULL, "image" text, "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL, "updatedAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL);
--> statement-breakpoint
CREATE TABLE auth."session" ("id" text NOT NULL PRIMARY KEY, "expiresAt" timestamptz NOT NULL, "token" text NOT NULL UNIQUE, "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL, "updatedAt" timestamptz NOT NULL, "ipAddress" text, "userAgent" text, "userId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE);
--> statement-breakpoint
CREATE TABLE auth."account" ("id" text NOT NULL PRIMARY KEY, "accountId" text NOT NULL, "providerId" text NOT NULL, "userId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL, "updatedAt" timestamptz NOT NULL);
--> statement-breakpoint
CREATE TABLE auth."verification" ("id" text NOT NULL PRIMARY KEY, "identifier" text NOT NULL, "value" text NOT NULL, "expiresAt" timestamptz NOT NULL, "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL, "updatedAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL);
--> statement-breakpoint
CREATE TABLE auth."rate_limit" ("id" text NOT NULL PRIMARY KEY, "key" text NOT NULL UNIQUE, "count" integer NOT NULL, "lastRequest" bigint NOT NULL);
--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON auth."session" ("userId");
--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON auth."account" ("userId");
--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON auth."verification" ("identifier");
--> statement-breakpoint
-- TBD-owned authorization: explicit administrator grants. Authentication alone grants nothing.
CREATE TABLE public.cms_administrators (
  user_id text PRIMARY KEY REFERENCES auth."user" ("id") ON DELETE CASCADE,
  origin text NOT NULL CHECK (origin IN ('first-administrator')),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
-- At most one first administrator can ever be provisioned, enforced by the database as well as by the provisioning lock.
CREATE UNIQUE INDEX cms_administrators_first ON public.cms_administrators ((true)) WHERE origin = 'first-administrator';
