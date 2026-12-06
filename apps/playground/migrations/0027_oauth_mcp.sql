-- Better Auth 1.7.29 JWT, MCP (OAuth provider) schema, derived from the library's own migration compiler and qualified
-- with the "auth" schema. Remote MCP is optional: these tables stay empty unless it is enabled.
CREATE TABLE auth."jwks" ("id" text NOT NULL PRIMARY KEY, "publicKey" text NOT NULL, "privateKey" text NOT NULL, "createdAt" timestamptz NOT NULL, "expiresAt" timestamptz, "alg" text, "crv" text);
--> statement-breakpoint
CREATE TABLE auth."oauthClient" ("id" text NOT NULL PRIMARY KEY, "clientId" text NOT NULL UNIQUE, "clientSecret" text, "clientDiscoveryId" text, "disabled" boolean, "skipConsent" boolean, "enableEndSession" boolean, "subjectType" text, "scopes" jsonb, "clientCredentialsScopes" jsonb, "userId" text REFERENCES auth."user" ("id") ON DELETE CASCADE, "createdAt" timestamptz, "updatedAt" timestamptz, "name" text, "uri" text, "icon" text, "contacts" jsonb, "tos" text, "policy" text, "softwareId" text, "softwareVersion" text, "softwareStatement" text, "redirectUris" jsonb NOT NULL, "postLogoutRedirectUris" jsonb, "backchannelLogoutUri" text, "backchannelLogoutSessionRequired" boolean, "tokenEndpointAuthMethod" text, "applicationType" text, "jwks" text, "jwksUri" text, "grantTypes" jsonb, "responseTypes" jsonb, "requirePKCE" boolean, "dpopBoundAccessTokens" boolean, "referenceId" text, "metadata" jsonb);
--> statement-breakpoint
CREATE TABLE auth."oauthResource" ("id" text NOT NULL PRIMARY KEY, "identifier" text NOT NULL UNIQUE, "name" text NOT NULL, "accessTokenTtl" integer, "refreshTokenTtl" integer, "signingAlgorithm" text, "signingKeyId" text, "allowedScopes" jsonb, "customClaims" jsonb, "dpopBoundAccessTokensRequired" boolean, "disabled" boolean, "createdAt" timestamptz, "updatedAt" timestamptz, "policyVersion" integer, "metadata" jsonb);
--> statement-breakpoint
CREATE TABLE auth."oauthClientResource" ("id" text NOT NULL PRIMARY KEY, "clientId" text NOT NULL REFERENCES auth."oauthClient" ("clientId") ON DELETE CASCADE, "resourceId" text NOT NULL REFERENCES auth."oauthResource" ("identifier") ON DELETE CASCADE, "metadata" jsonb, "createdAt" timestamptz);
--> statement-breakpoint
CREATE TABLE auth."oauthRefreshToken" ("id" text NOT NULL PRIMARY KEY, "token" text NOT NULL UNIQUE, "clientId" text NOT NULL REFERENCES auth."oauthClient" ("clientId") ON DELETE CASCADE, "sessionId" text REFERENCES auth."session" ("id") ON DELETE SET NULL, "userId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE, "referenceId" text, "authorizationCodeId" text, "resources" jsonb, "requestedUserInfoClaims" jsonb, "expiresAt" timestamptz NOT NULL, "createdAt" timestamptz NOT NULL, "revoked" timestamptz, "rotatedAt" timestamptz, "rotationReplayResponse" text, "rotationReplayExpiresAt" timestamptz, "authTime" timestamptz, "confirmation" jsonb, "scopes" jsonb NOT NULL);
--> statement-breakpoint
CREATE TABLE auth."oauthAccessToken" ("id" text NOT NULL PRIMARY KEY, "token" text NOT NULL UNIQUE, "clientId" text NOT NULL REFERENCES auth."oauthClient" ("clientId") ON DELETE CASCADE, "sessionId" text REFERENCES auth."session" ("id") ON DELETE SET NULL, "userId" text REFERENCES auth."user" ("id") ON DELETE CASCADE, "referenceId" text, "authorizationCodeId" text, "resources" jsonb, "requestedUserInfoClaims" jsonb, "refreshId" text REFERENCES auth."oauthRefreshToken" ("id") ON DELETE CASCADE, "expiresAt" timestamptz NOT NULL, "createdAt" timestamptz NOT NULL, "revoked" timestamptz, "confirmation" jsonb, "scopes" jsonb NOT NULL);
--> statement-breakpoint
CREATE TABLE auth."oauthConsent" ("id" text NOT NULL PRIMARY KEY, "clientId" text NOT NULL REFERENCES auth."oauthClient" ("clientId") ON DELETE CASCADE, "userId" text REFERENCES auth."user" ("id") ON DELETE CASCADE, "referenceId" text, "resources" jsonb, "requestedUserInfoClaims" jsonb, "scopes" jsonb NOT NULL, "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL);
--> statement-breakpoint
CREATE TABLE auth."oauthClientAssertion" ("id" text NOT NULL PRIMARY KEY, "expiresAt" timestamptz NOT NULL);
--> statement-breakpoint
CREATE INDEX "oauthClient_userId_idx" ON auth."oauthClient" ("userId");
--> statement-breakpoint
CREATE INDEX "oauthClientResource_clientId_idx" ON auth."oauthClientResource" ("clientId");
--> statement-breakpoint
CREATE INDEX "oauthClientResource_resourceId_idx" ON auth."oauthClientResource" ("resourceId");
--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_clientId_idx" ON auth."oauthRefreshToken" ("clientId");
--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_sessionId_idx" ON auth."oauthRefreshToken" ("sessionId");
--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_userId_idx" ON auth."oauthRefreshToken" ("userId");
--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON auth."oauthRefreshToken" ("authorizationCodeId");
--> statement-breakpoint
CREATE INDEX "oauthAccessToken_clientId_idx" ON auth."oauthAccessToken" ("clientId");
--> statement-breakpoint
CREATE INDEX "oauthAccessToken_sessionId_idx" ON auth."oauthAccessToken" ("sessionId");
--> statement-breakpoint
CREATE INDEX "oauthAccessToken_userId_idx" ON auth."oauthAccessToken" ("userId");
--> statement-breakpoint
CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON auth."oauthAccessToken" ("authorizationCodeId");
--> statement-breakpoint
CREATE INDEX "oauthAccessToken_refreshId_idx" ON auth."oauthAccessToken" ("refreshId");
--> statement-breakpoint
CREATE INDEX "oauthConsent_clientId_idx" ON auth."oauthConsent" ("clientId");
--> statement-breakpoint
CREATE INDEX "oauthConsent_userId_idx" ON auth."oauthConsent" ("userId");
--> statement-breakpoint
CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_uidx" ON auth."oauthClientResource" ("clientId", "resourceId");
--> statement-breakpoint
-- TBD-owned grant: the single authoritative record of what an administrator allowed an application to do through
-- Remote MCP (permissions, models, locales). OAuth proves the client and the consent; this table bounds the access, and
-- each Remote MCP request needs this row, the consent row, an enabled client and a current administrator grant. Removing
-- any of them revokes access immediately. One grant per administrator and client; cascades with either side.
CREATE TABLE auth.mcp_grant (
  "userId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE,
  "clientId" text NOT NULL REFERENCES auth."oauthClient" ("clientId") ON DELETE CASCADE,
  permissions jsonb NOT NULL,
  models jsonb NOT NULL,
  locales jsonb NOT NULL,
  "offlineAccess" boolean NOT NULL DEFAULT false,
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY ("userId", "clientId")
);
