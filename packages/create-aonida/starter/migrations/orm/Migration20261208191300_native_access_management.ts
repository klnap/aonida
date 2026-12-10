import { Migration } from '@aonida/cms/migrations'

/** Native user lifecycle and RBAC state. Better Auth remains the authority for credentials and sessions. */
export class Migration20261208191300_native_access_management extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE public.cms_users (
      user_id text PRIMARY KEY REFERENCES auth."user" (id) ON DELETE CASCADE,
      first_name text NOT NULL DEFAULT '',
      last_name text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      profile jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(profile) = 'object'),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );`)
    this.addSql(`INSERT INTO public.cms_users (user_id, first_name, last_name)
      SELECT id, name, '' FROM auth."user"
      ON CONFLICT (user_id) DO NOTHING;`)
    this.addSql(`CREATE TABLE public.cms_roles (
      id text PRIMARY KEY,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      permissions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(permissions) = 'array'),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      created_by text REFERENCES auth."user" (id) ON DELETE SET NULL,
      updated_by text REFERENCES auth."user" (id) ON DELETE SET NULL,
      CONSTRAINT cms_roles_name_nonempty CHECK (length(btrim(name)) BETWEEN 1 AND 120)
    );`)
    this.addSql(`CREATE UNIQUE INDEX cms_roles_name_unique ON public.cms_roles (lower(name));`)
    this.addSql(`CREATE TABLE public.cms_user_roles (
      user_id text NOT NULL REFERENCES auth."user" (id) ON DELETE CASCADE,
      role_id text NOT NULL REFERENCES public.cms_roles (id) ON DELETE RESTRICT,
      granted_by text REFERENCES auth."user" (id) ON DELETE SET NULL,
      granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (user_id, role_id)
    );`)
    this.addSql(`CREATE INDEX cms_user_roles_role_id_idx ON public.cms_user_roles (role_id, user_id);`)
    this.addSql(`CREATE TABLE public.cms_invitations (
      id text PRIMARY KEY,
      email text NOT NULL,
      role_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(role_ids) = 'array'),
      token_digest bytea NOT NULL UNIQUE,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      created_by text REFERENCES auth."user" (id) ON DELETE SET NULL,
      accepted_at timestamptz,
      accepted_user_id text REFERENCES auth."user" (id) ON DELETE SET NULL,
      revoked_at timestamptz,
      CONSTRAINT cms_invitations_email_normalized CHECK (email = lower(btrim(email)))
    );`)
    this.addSql(`CREATE UNIQUE INDEX cms_invitations_one_pending_email ON public.cms_invitations (email) WHERE status = 'pending';`)
    this.addSql(`CREATE INDEX cms_invitations_status_created_idx ON public.cms_invitations (status, created_at DESC);`)
  }
}
