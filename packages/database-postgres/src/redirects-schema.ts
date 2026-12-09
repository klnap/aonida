export const DEFAULT_REDIRECT_SCOPE_ID = '00000000-0000-4000-8000-000000000001'

export const redirectScopeSchemaStatements = [
  `CREATE TABLE public.cms_redirect_scope (
    id uuid PRIMARY KEY,
    key text NOT NULL UNIQUE,
    name text NOT NULL,
    description text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT cms_redirect_scope_key_format CHECK (key ~ '^[a-z][a-z0-9-]{0,62}$'),
    CONSTRAINT cms_redirect_scope_name_length CHECK (length(name) BETWEEN 1 AND 120),
    CONSTRAINT cms_redirect_scope_description_length CHECK (description IS NULL OR length(description) <= 500)
  )`,
  `INSERT INTO public.cms_redirect_scope (id, key, name) VALUES ('${DEFAULT_REDIRECT_SCOPE_ID}'::uuid, 'default', 'Default')`,
] as const

export const redirectsSchemaStatements = [
  ...redirectScopeSchemaStatements,
  `CREATE TABLE public.cms_redirect_rule (
    id uuid PRIMARY KEY,
    scope_id uuid NOT NULL,
    source_path text NOT NULL,
    destination_path text NOT NULL,
    status_code smallint NOT NULL CHECK (status_code IN (301, 302)),
    enabled boolean NOT NULL DEFAULT true,
    origin text NOT NULL CHECK (origin IN ('manual', 'automatic')),
    notes text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT cms_redirect_scope_source_unique UNIQUE (scope_id, source_path),
    CONSTRAINT cms_redirect_scope_fk FOREIGN KEY (scope_id) REFERENCES public.cms_redirect_scope(id) ON DELETE RESTRICT,
    CONSTRAINT cms_redirect_source_length CHECK (length(source_path) BETWEEN 1 AND 4096),
    CONSTRAINT cms_redirect_destination_length CHECK (length(destination_path) BETWEEN 1 AND 4096),
    CONSTRAINT cms_redirect_notes_length CHECK (notes IS NULL OR length(notes) <= 2000)
  )`,
  `CREATE INDEX cms_redirect_scope_updated_idx ON public.cms_redirect_rule (scope_id, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_scope_status_idx ON public.cms_redirect_rule (scope_id, status_code, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_scope_origin_idx ON public.cms_redirect_rule (scope_id, origin, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_scope_enabled_idx ON public.cms_redirect_rule (scope_id, enabled, updated_at DESC, id)`,
] as const

/** Forward-only upgrade for the original unscoped table; every old rule is assigned to `default`. */
export const redirectsScopeUpgradeStatements = [
  ...redirectScopeSchemaStatements,
  `ALTER TABLE public.cms_redirect_rule ADD COLUMN scope_id uuid`,
  `UPDATE public.cms_redirect_rule SET scope_id = '${DEFAULT_REDIRECT_SCOPE_ID}'::uuid WHERE scope_id IS NULL`,
  `ALTER TABLE public.cms_redirect_rule ALTER COLUMN scope_id SET NOT NULL`,
  `ALTER TABLE public.cms_redirect_rule DROP CONSTRAINT cms_redirect_source_unique`,
  `ALTER TABLE public.cms_redirect_rule ADD CONSTRAINT cms_redirect_scope_source_unique UNIQUE (scope_id, source_path)`,
  `ALTER TABLE public.cms_redirect_rule ADD CONSTRAINT cms_redirect_scope_fk FOREIGN KEY (scope_id) REFERENCES public.cms_redirect_scope(id) ON DELETE RESTRICT`,
  `CREATE INDEX cms_redirect_scope_updated_idx ON public.cms_redirect_rule (scope_id, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_scope_status_idx ON public.cms_redirect_rule (scope_id, status_code, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_scope_origin_idx ON public.cms_redirect_rule (scope_id, origin, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_scope_enabled_idx ON public.cms_redirect_rule (scope_id, enabled, updated_at DESC, id)`,
] as const
