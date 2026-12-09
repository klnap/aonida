import { Migration } from '@aonida/cms/migrations'

/** Team role links reuse existing native roles; effective permissions are resolved at request time. */
export class Migration20261209120000_native_team_roles extends Migration {
  override up(): void {
    this.addSql('ALTER TABLE public.cms_teams ADD COLUMN authorization_version bigint NOT NULL DEFAULT 1 CHECK (authorization_version > 0);')
    this.addSql(`CREATE TABLE public.cms_team_roles (
      team_id text NOT NULL REFERENCES public.cms_teams (id) ON DELETE CASCADE,
      role_id text NOT NULL REFERENCES public.cms_roles (id) ON DELETE RESTRICT,
      assigned_by text REFERENCES auth."user" (id) ON DELETE SET NULL,
      assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (team_id, role_id)
    );`)
    this.addSql('CREATE INDEX cms_team_roles_role_id_idx ON public.cms_team_roles (role_id, team_id);')
  }
}
