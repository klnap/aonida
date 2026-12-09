export const redirectsSchemaStatements = [
  `CREATE TABLE public.cms_redirect_rule (
    id uuid PRIMARY KEY,
    source_path text NOT NULL,
    destination_path text NOT NULL,
    status_code smallint NOT NULL CHECK (status_code IN (301, 302)),
    enabled boolean NOT NULL DEFAULT true,
    origin text NOT NULL CHECK (origin IN ('manual', 'automatic')),
    notes text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT cms_redirect_source_unique UNIQUE (source_path),
    CONSTRAINT cms_redirect_source_length CHECK (length(source_path) BETWEEN 1 AND 4096),
    CONSTRAINT cms_redirect_destination_length CHECK (length(destination_path) BETWEEN 1 AND 4096),
    CONSTRAINT cms_redirect_notes_length CHECK (notes IS NULL OR length(notes) <= 2000)
  )`,
  `CREATE INDEX cms_redirect_updated_idx ON public.cms_redirect_rule (updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_status_idx ON public.cms_redirect_rule (status_code, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_origin_idx ON public.cms_redirect_rule (origin, updated_at DESC, id)`,
  `CREATE INDEX cms_redirect_enabled_idx ON public.cms_redirect_rule (enabled, updated_at DESC, id)`,
] as const
