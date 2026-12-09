import { Migration } from '@aonida/database-postgres'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261209195324_redirects_scope extends Migration {
  override up(): void {
    this.addSql("CREATE TABLE public.cms_redirect_scope (\n    id uuid PRIMARY KEY,\n    key text NOT NULL UNIQUE,\n    name text NOT NULL,\n    description text,\n    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n    CONSTRAINT cms_redirect_scope_key_format CHECK (key ~ '^[a-z][a-z0-9-]{0,62}$'),\n    CONSTRAINT cms_redirect_scope_name_length CHECK (length(name) BETWEEN 1 AND 120),\n    CONSTRAINT cms_redirect_scope_description_length CHECK (description IS NULL OR length(description) <= 500)\n  );")
    this.addSql("INSERT INTO public.cms_redirect_scope (id, key, name) VALUES ('00000000-0000-4000-8000-000000000001'::uuid, 'default', 'Default');")
    this.addSql("CREATE TABLE public.cms_redirect_rule (\n    id uuid PRIMARY KEY,\n    scope_id uuid NOT NULL,\n    source_path text NOT NULL,\n    destination_path text NOT NULL,\n    status_code smallint NOT NULL CHECK (status_code IN (301, 302)),\n    enabled boolean NOT NULL DEFAULT true,\n    origin text NOT NULL CHECK (origin IN ('manual', 'automatic')),\n    notes text,\n    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),\n    CONSTRAINT cms_redirect_scope_source_unique UNIQUE (scope_id, source_path),\n    CONSTRAINT cms_redirect_scope_fk FOREIGN KEY (scope_id) REFERENCES public.cms_redirect_scope(id) ON DELETE RESTRICT,\n    CONSTRAINT cms_redirect_source_length CHECK (length(source_path) BETWEEN 1 AND 4096),\n    CONSTRAINT cms_redirect_destination_length CHECK (length(destination_path) BETWEEN 1 AND 4096),\n    CONSTRAINT cms_redirect_notes_length CHECK (notes IS NULL OR length(notes) <= 2000)\n  );")
    this.addSql("CREATE INDEX cms_redirect_scope_updated_idx ON public.cms_redirect_rule (scope_id, updated_at DESC, id);")
    this.addSql("CREATE INDEX cms_redirect_scope_status_idx ON public.cms_redirect_rule (scope_id, status_code, updated_at DESC, id);")
    this.addSql("CREATE INDEX cms_redirect_scope_origin_idx ON public.cms_redirect_rule (scope_id, origin, updated_at DESC, id);")
    this.addSql("CREATE INDEX cms_redirect_scope_enabled_idx ON public.cms_redirect_rule (scope_id, enabled, updated_at DESC, id);")
  }
}
