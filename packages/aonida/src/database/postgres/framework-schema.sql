-- Framework-owned tables for a new installation. Model tables are compiled from the application configuration.
CREATE SCHEMA auth;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;

CREATE TABLE auth.account (
    id text NOT NULL,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "userId" text NOT NULL,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp with time zone,
    "refreshTokenExpiresAt" timestamp with time zone,
    scope text,
    password text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE auth.apikey (
    id text NOT NULL,
    "configId" text NOT NULL,
    name text,
    start text,
    "referenceId" text NOT NULL,
    prefix text,
    key text NOT NULL,
    "refillInterval" integer,
    "refillAmount" integer,
    "lastRefillAt" timestamp with time zone,
    enabled boolean,
    "rateLimitEnabled" boolean,
    "rateLimitTimeWindow" integer,
    "rateLimitMax" integer,
    "requestCount" integer,
    remaining integer,
    "lastRequest" timestamp with time zone,
    "expiresAt" timestamp with time zone,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    permissions text,
    metadata text
);

CREATE TABLE auth.jwks (
    id text NOT NULL,
    "publicKey" text NOT NULL,
    "privateKey" text NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "expiresAt" timestamp with time zone,
    alg text,
    crv text
);

CREATE TABLE auth.layout_preference (
    scope text NOT NULL,
    "userId" text,
    payload jsonb NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    "updatedBy" text NOT NULL,
    CONSTRAINT layout_preference_payload_check CHECK ((octet_length((payload)::text) <= 16384)),
    CONSTRAINT layout_preference_scope_check CHECK (((scope ~ '^[a-z][a-z0-9]*([.-][a-z0-9]+)*$'::text) AND (length(scope) <= 120)))
);

CREATE TABLE auth.mcp_grant (
    "userId" text NOT NULL,
    "clientId" text NOT NULL,
    permissions jsonb NOT NULL,
    models jsonb NOT NULL,
    locales jsonb NOT NULL,
    "offlineAccess" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE auth."oauthAccessToken" (
    id text NOT NULL,
    token text NOT NULL,
    "clientId" text NOT NULL,
    "sessionId" text,
    "userId" text,
    "referenceId" text,
    "authorizationCodeId" text,
    resources jsonb,
    "requestedUserInfoClaims" jsonb,
    "refreshId" text,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    revoked timestamp with time zone,
    confirmation jsonb,
    scopes jsonb NOT NULL
);

CREATE TABLE auth."oauthClient" (
    id text NOT NULL,
    "clientId" text NOT NULL,
    "clientSecret" text,
    "clientDiscoveryId" text,
    disabled boolean,
    "skipConsent" boolean,
    "enableEndSession" boolean,
    "subjectType" text,
    scopes jsonb,
    "clientCredentialsScopes" jsonb,
    "userId" text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    name text,
    uri text,
    icon text,
    contacts jsonb,
    tos text,
    policy text,
    "softwareId" text,
    "softwareVersion" text,
    "softwareStatement" text,
    "redirectUris" jsonb NOT NULL,
    "postLogoutRedirectUris" jsonb,
    "backchannelLogoutUri" text,
    "backchannelLogoutSessionRequired" boolean,
    "tokenEndpointAuthMethod" text,
    "applicationType" text,
    jwks text,
    "jwksUri" text,
    "grantTypes" jsonb,
    "responseTypes" jsonb,
    "requirePKCE" boolean,
    "dpopBoundAccessTokens" boolean,
    "referenceId" text,
    metadata jsonb
);

CREATE TABLE auth."oauthClientAssertion" (
    id text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL
);

CREATE TABLE auth."oauthClientResource" (
    id text NOT NULL,
    "clientId" text NOT NULL,
    "resourceId" text NOT NULL,
    metadata jsonb,
    "createdAt" timestamp with time zone
);

CREATE TABLE auth."oauthConsent" (
    id text NOT NULL,
    "clientId" text NOT NULL,
    "userId" text,
    "referenceId" text,
    resources jsonb,
    "requestedUserInfoClaims" jsonb,
    scopes jsonb NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL
);

CREATE TABLE auth."oauthRefreshToken" (
    id text NOT NULL,
    token text NOT NULL,
    "clientId" text NOT NULL,
    "sessionId" text,
    "userId" text NOT NULL,
    "referenceId" text,
    "authorizationCodeId" text,
    resources jsonb,
    "requestedUserInfoClaims" jsonb,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone NOT NULL,
    revoked timestamp with time zone,
    "rotatedAt" timestamp with time zone,
    "rotationReplayResponse" text,
    "rotationReplayExpiresAt" timestamp with time zone,
    "authTime" timestamp with time zone,
    confirmation jsonb,
    scopes jsonb NOT NULL
);

CREATE TABLE auth."oauthResource" (
    id text NOT NULL,
    identifier text NOT NULL,
    name text NOT NULL,
    "accessTokenTtl" integer,
    "refreshTokenTtl" integer,
    "signingAlgorithm" text,
    "signingKeyId" text,
    "allowedScopes" jsonb,
    "customClaims" jsonb,
    "dpopBoundAccessTokensRequired" boolean,
    disabled boolean,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "policyVersion" integer,
    metadata jsonb
);

CREATE TABLE auth.rate_limit (
    id text NOT NULL,
    key text NOT NULL,
    count integer NOT NULL,
    "lastRequest" bigint NOT NULL
);

CREATE TABLE auth.session (
    id text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    token text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "userId" text NOT NULL
);

CREATE TABLE auth."user" (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    "emailVerified" boolean NOT NULL,
    image text,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE auth.verification (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.cms_administrators (
    user_id text NOT NULL,
    origin text NOT NULL,
    granted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT cms_administrators_origin_check CHECK ((origin = 'first-administrator'::text))
);

CREATE TABLE public.cms_content_locales (
    code text NOT NULL,
    label text NOT NULL,
    direction text NOT NULL,
    flag text,
    CONSTRAINT ck_cms_content_locale_code CHECK (((length(code) >= 1) AND (length(code) <= 128))),
    CONSTRAINT ck_cms_content_locale_direction CHECK ((direction = ANY (ARRAY['ltr'::text, 'rtl'::text]))),
    CONSTRAINT ck_cms_content_locale_flag CHECK (((flag IS NULL) OR (flag ~ '^[A-Z]{2}$'::text))),
    CONSTRAINT ck_cms_content_locale_label CHECK ((((length(btrim(label)) >= 1) AND (length(btrim(label)) <= 120)) AND (label = btrim(label))))
);

CREATE TABLE public.cms_model_locale_policies (
    model text NOT NULL,
    locale text NOT NULL,
    CONSTRAINT ck_cms_model_locale_policy_model CHECK (((length(btrim(model)) >= 1) AND (model = btrim(model))))
);

CREATE TABLE public.cms_project_settings (
    id smallint NOT NULL,
    project_name text NOT NULL,
    default_locale text NOT NULL,
    initialized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ck_cms_project_name CHECK ((((length(btrim(project_name)) >= 1) AND (length(btrim(project_name)) <= 120)) AND (project_name = btrim(project_name)))),
    CONSTRAINT ck_cms_project_settings_singleton CHECK ((id = 1))
);

CREATE TABLE public.content_outbox_delivery (
    event_id uuid NOT NULL,
    target text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    lease_token uuid,
    lease_until timestamp with time zone,
    last_outcome text,
    finished_at timestamp with time zone,
    last_error_code text,
    last_http_status smallint,
    CONSTRAINT ck_content_outbox_error_code CHECK (((last_error_code IS NULL) OR ((length(last_error_code) >= 1) AND (length(last_error_code) <= 64)))),
    CONSTRAINT ck_content_outbox_http_status CHECK (((last_http_status IS NULL) OR ((last_http_status >= 100) AND (last_http_status <= 599)))),
    CONSTRAINT content_outbox_delivery_attempts_check CHECK (((attempts >= 0) AND (attempts <= 8))),
    CONSTRAINT content_outbox_delivery_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'skipped'::text, 'rejected'::text, 'exhausted'::text])))
);

CREATE TABLE public.content_outbox_event (
    id uuid NOT NULL,
    event jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE public.content_trash (
    model text NOT NULL,
    document_id text NOT NULL,
    trashed_at timestamp with time zone NOT NULL,
    actor_id text
);

CREATE TABLE public.editorial_comment_threads (
    id text NOT NULL,
    model text NOT NULL,
    document_id text NOT NULL,
    anchor_key text NOT NULL,
    anchor jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by jsonb,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT ck_comment_resolution CHECK (((resolved_at IS NULL) = (resolved_by IS NULL)))
);

CREATE TABLE public.editorial_comments (
    id text NOT NULL,
    thread_id text NOT NULL,
    is_root boolean NOT NULL,
    author jsonb NOT NULL,
    content jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    edited_at timestamp with time zone,
    version integer DEFAULT 1 NOT NULL,
    reply_to_comment_id text,
    CONSTRAINT ck_comment_reply_target_root CHECK (((NOT is_root) OR (reply_to_comment_id IS NULL)))
);

CREATE TABLE public.media_index_state (
    id text NOT NULL,
    schema text NOT NULL
);

CREATE TABLE public.media_objects (
    model text NOT NULL,
    id text NOT NULL,
    storage text NOT NULL,
    state text NOT NULL,
    kind text,
    created_at timestamp with time zone NOT NULL,
    file jsonb
);

CREATE TABLE public.media_references (
    asset_model text NOT NULL,
    asset_id text NOT NULL,
    owner_model text NOT NULL,
    owner_id text NOT NULL,
    scope text NOT NULL,
    record_id text NOT NULL,
    locale text NOT NULL,
    path text NOT NULL
);

-- Content owns this derived reverse-reference projection. Model and module identities are scalar values;
-- there are deliberately no foreign keys into independently owned model tables.
CREATE TABLE public.content_reference_index (
    source_model text NOT NULL,
    source_id text NOT NULL,
    target_model text NOT NULL,
    target_id text NOT NULL,
    path text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('relationship','link','media')),
    weak boolean NOT NULL DEFAULT false,
    stage text NOT NULL CHECK (stage IN ('draft','published')),
    scope text NOT NULL CHECK (scope IN ('shared','localized')),
    locale text NOT NULL DEFAULT '',
    media_kind text CHECK (media_kind IS NULL OR media_kind IN ('visual','image','video')),
    trashed boolean NOT NULL DEFAULT false,
    CONSTRAINT content_reference_index_pkey PRIMARY KEY (source_model,source_id,target_model,target_id,path,kind,stage,scope,locale)
);

CREATE TABLE public.content_reference_index_state (
    model text NOT NULL,
    fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
    indexed_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT content_reference_index_state_pkey PRIMARY KEY (model)
);

CREATE TABLE public.operation_logs (
    id text NOT NULL,
    operation_id text NOT NULL,
    correlation_id text NOT NULL,
    action text NOT NULL,
    actor_type text NOT NULL,
    actor_id text,
    source text NOT NULL,
    resource_type text NOT NULL,
    resource_model text,
    resource_id text NOT NULL,
    locale text,
    scope text,
    version_before integer,
    version_after integer,
    changed_fields text[] DEFAULT '{}'::text[] NOT NULL,
    changes jsonb DEFAULT '[]'::jsonb NOT NULL,
    revision_references text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.query_playground_installation (
    singleton boolean DEFAULT true NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    CONSTRAINT query_playground_installation_singleton_check CHECK (singleton)
);

CREATE TABLE public.query_playground_library (
    actor text NOT NULL,
    library jsonb DEFAULT '{"groups": [], "presets": []}'::jsonb NOT NULL,
    CONSTRAINT query_playground_library_actor_check CHECK (((char_length(actor) >= 1) AND (char_length(actor) <= 128))),
    CONSTRAINT query_playground_library_size CHECK ((octet_length((library)::text) <= 1800000))
);

ALTER TABLE ONLY auth.account
    ADD CONSTRAINT account_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth.apikey
    ADD CONSTRAINT apikey_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth.jwks
    ADD CONSTRAINT jwks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth.mcp_grant
    ADD CONSTRAINT mcp_grant_pkey PRIMARY KEY ("userId", "clientId");

ALTER TABLE ONLY auth."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_token_key" UNIQUE (token);

ALTER TABLE ONLY auth."oauthClientAssertion"
    ADD CONSTRAINT "oauthClientAssertion_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth."oauthClientResource"
    ADD CONSTRAINT "oauthClientResource_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth."oauthClient"
    ADD CONSTRAINT "oauthClient_clientId_key" UNIQUE ("clientId");

ALTER TABLE ONLY auth."oauthClient"
    ADD CONSTRAINT "oauthClient_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth."oauthConsent"
    ADD CONSTRAINT "oauthConsent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth."oauthRefreshToken"
    ADD CONSTRAINT "oauthRefreshToken_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth."oauthRefreshToken"
    ADD CONSTRAINT "oauthRefreshToken_token_key" UNIQUE (token);

ALTER TABLE ONLY auth."oauthResource"
    ADD CONSTRAINT "oauthResource_identifier_key" UNIQUE (identifier);

ALTER TABLE ONLY auth."oauthResource"
    ADD CONSTRAINT "oauthResource_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY auth.rate_limit
    ADD CONSTRAINT rate_limit_key_key UNIQUE (key);

ALTER TABLE ONLY auth.rate_limit
    ADD CONSTRAINT rate_limit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth.session
    ADD CONSTRAINT session_token_key UNIQUE (token);

ALTER TABLE ONLY auth."user"
    ADD CONSTRAINT user_email_key UNIQUE (email);

ALTER TABLE ONLY auth."user"
    ADD CONSTRAINT user_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth.verification
    ADD CONSTRAINT verification_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.cms_administrators
    ADD CONSTRAINT cms_administrators_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.cms_content_locales
    ADD CONSTRAINT cms_content_locales_pkey PRIMARY KEY (code);

ALTER TABLE ONLY public.cms_project_settings
    ADD CONSTRAINT cms_project_settings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.content_outbox_delivery
    ADD CONSTRAINT content_outbox_delivery_pkey PRIMARY KEY (event_id, target);

ALTER TABLE ONLY public.content_outbox_event
    ADD CONSTRAINT content_outbox_event_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.content_trash
    ADD CONSTRAINT content_trash_model_document_id_pk PRIMARY KEY (model, document_id);

ALTER TABLE ONLY public.editorial_comment_threads
    ADD CONSTRAINT editorial_comment_threads_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.editorial_comments
    ADD CONSTRAINT editorial_comments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.media_index_state
    ADD CONSTRAINT media_index_state_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.media_objects
    ADD CONSTRAINT media_objects_model_id_pk PRIMARY KEY (model, id);

ALTER TABLE ONLY public.media_references
    ADD CONSTRAINT media_references_asset_model_asset_id_owner_model_owner_id_scop PRIMARY KEY (asset_model, asset_id, owner_model, owner_id, scope, record_id, locale, path);

ALTER TABLE ONLY public.operation_logs
    ADD CONSTRAINT operation_logs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.cms_model_locale_policies
    ADD CONSTRAINT pk_cms_model_locale_policies PRIMARY KEY (model, locale);

ALTER TABLE ONLY public.query_playground_installation
    ADD CONSTRAINT query_playground_installation_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY public.query_playground_library
    ADD CONSTRAINT query_playground_library_pkey PRIMARY KEY (actor);

CREATE INDEX "account_userId_idx" ON auth.account USING btree ("userId");

CREATE INDEX "apikey_configId_idx" ON auth.apikey USING btree ("configId");

CREATE UNIQUE INDEX apikey_key_idx ON auth.apikey USING btree (key);

CREATE INDEX "apikey_referenceId_idx" ON auth.apikey USING btree ("referenceId");

CREATE UNIQUE INDEX layout_preference_personal ON auth.layout_preference USING btree (scope, "userId") WHERE ("userId" IS NOT NULL);

CREATE UNIQUE INDEX layout_preference_project ON auth.layout_preference USING btree (scope) WHERE ("userId" IS NULL);

CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON auth."oauthAccessToken" USING btree ("authorizationCodeId");

CREATE INDEX "oauthAccessToken_clientId_idx" ON auth."oauthAccessToken" USING btree ("clientId");

CREATE INDEX "oauthAccessToken_refreshId_idx" ON auth."oauthAccessToken" USING btree ("refreshId");

CREATE INDEX "oauthAccessToken_sessionId_idx" ON auth."oauthAccessToken" USING btree ("sessionId");

CREATE INDEX "oauthAccessToken_userId_idx" ON auth."oauthAccessToken" USING btree ("userId");

CREATE INDEX "oauthClientResource_clientId_idx" ON auth."oauthClientResource" USING btree ("clientId");

CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_uidx" ON auth."oauthClientResource" USING btree ("clientId", "resourceId");

CREATE INDEX "oauthClientResource_resourceId_idx" ON auth."oauthClientResource" USING btree ("resourceId");

CREATE INDEX "oauthClient_userId_idx" ON auth."oauthClient" USING btree ("userId");

CREATE INDEX "oauthConsent_clientId_idx" ON auth."oauthConsent" USING btree ("clientId");

CREATE INDEX "oauthConsent_userId_idx" ON auth."oauthConsent" USING btree ("userId");

CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON auth."oauthRefreshToken" USING btree ("authorizationCodeId");

CREATE INDEX "oauthRefreshToken_clientId_idx" ON auth."oauthRefreshToken" USING btree ("clientId");

CREATE INDEX "oauthRefreshToken_sessionId_idx" ON auth."oauthRefreshToken" USING btree ("sessionId");

CREATE INDEX "oauthRefreshToken_userId_idx" ON auth."oauthRefreshToken" USING btree ("userId");

CREATE INDEX "session_userId_idx" ON auth.session USING btree ("userId");

CREATE INDEX verification_identifier_idx ON auth.verification USING btree (identifier);

CREATE UNIQUE INDEX cms_administrators_first ON public.cms_administrators USING btree ((true)) WHERE (origin = 'first-administrator'::text);

CREATE INDEX content_outbox_event_created ON public.content_outbox_event USING btree (created_at, id);

CREATE INDEX content_outbox_pending ON public.content_outbox_delivery USING btree (available_at, event_id, target) WHERE (status = 'pending'::text);

CREATE INDEX content_outbox_terminal ON public.content_outbox_delivery USING btree (finished_at DESC, event_id, target) WHERE (status = ANY (ARRAY['rejected'::text, 'exhausted'::text]));

CREATE INDEX ix_cms_model_locale_policies_locale ON public.cms_model_locale_policies USING btree (locale);

CREATE INDEX ix_comment_thread_replies ON public.editorial_comments USING btree (thread_id, created_at, id);

CREATE INDEX ix_comment_threads_document ON public.editorial_comment_threads USING btree (model, document_id, created_at, id);

CREATE INDEX ix_comment_threads_model_locale ON public.editorial_comment_threads USING btree (model, ((anchor ->> 'locale'::text)));

CREATE INDEX ix_content_reference_target ON public.content_reference_index USING btree (target_model,target_id,stage,locale,weak,trashed,source_model,source_id);

CREATE INDEX ix_content_reference_source ON public.content_reference_index USING btree (source_model,source_id,stage,scope,locale);

CREATE INDEX ix_media_references_locale_owner ON public.media_references USING btree (locale, owner_model);

CREATE INDEX ix_media_references_owner ON public.media_references USING btree (owner_model, owner_id, scope);

CREATE INDEX ix_operation_logs_action_created ON public.operation_logs USING btree (action, created_at, id);

CREATE INDEX ix_operation_logs_correlation ON public.operation_logs USING btree (correlation_id);

CREATE INDEX ix_operation_logs_operation ON public.operation_logs USING btree (operation_id);

CREATE INDEX ix_operation_logs_resource_created ON public.operation_logs USING btree (resource_type, resource_model, resource_id, created_at, id);

CREATE UNIQUE INDEX uq_cms_content_locale_code_ci ON public.cms_content_locales USING btree (lower(code));

CREATE UNIQUE INDEX ux_comment_thread_root ON public.editorial_comments USING btree (thread_id) WHERE is_root;

CREATE UNIQUE INDEX ux_operation_logs_idempotent ON public.operation_logs USING btree (operation_id, action, resource_type, COALESCE(resource_model, ''::text), resource_id);

ALTER TABLE ONLY auth.account
    ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth.apikey
    ADD CONSTRAINT "apikey_referenceId_fkey" FOREIGN KEY ("referenceId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth.layout_preference
    ADD CONSTRAINT "layout_preference_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth.mcp_grant
    ADD CONSTRAINT "mcp_grant_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE;

ALTER TABLE ONLY auth.mcp_grant
    ADD CONSTRAINT "mcp_grant_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_refreshId_fkey" FOREIGN KEY ("refreshId") REFERENCES auth."oauthRefreshToken"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES auth.session(id) ON DELETE SET NULL;

ALTER TABLE ONLY auth."oauthAccessToken"
    ADD CONSTRAINT "oauthAccessToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthClientResource"
    ADD CONSTRAINT "oauthClientResource_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthClientResource"
    ADD CONSTRAINT "oauthClientResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES auth."oauthResource"(identifier) ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthClient"
    ADD CONSTRAINT "oauthClient_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthConsent"
    ADD CONSTRAINT "oauthConsent_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthConsent"
    ADD CONSTRAINT "oauthConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthRefreshToken"
    ADD CONSTRAINT "oauthRefreshToken_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES auth."oauthClient"("clientId") ON DELETE CASCADE;

ALTER TABLE ONLY auth."oauthRefreshToken"
    ADD CONSTRAINT "oauthRefreshToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES auth.session(id) ON DELETE SET NULL;

ALTER TABLE ONLY auth."oauthRefreshToken"
    ADD CONSTRAINT "oauthRefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY auth.session
    ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.cms_administrators
    ADD CONSTRAINT cms_administrators_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.cms_model_locale_policies
    ADD CONSTRAINT cms_model_locale_policies_locale_fkey FOREIGN KEY (locale) REFERENCES public.cms_content_locales(code) ON DELETE RESTRICT;

ALTER TABLE ONLY public.cms_project_settings
    ADD CONSTRAINT cms_project_settings_default_locale_fkey FOREIGN KEY (default_locale) REFERENCES public.cms_content_locales(code) ON DELETE RESTRICT;

ALTER TABLE ONLY public.content_outbox_delivery
    ADD CONSTRAINT content_outbox_delivery_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.content_outbox_event(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.editorial_comments
    ADD CONSTRAINT editorial_comments_thread_id_editorial_comment_threads_id_fk FOREIGN KEY (thread_id) REFERENCES public.editorial_comment_threads(id) ON DELETE CASCADE;

INSERT INTO public.query_playground_installation DEFAULT VALUES;
