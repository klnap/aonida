import { Migration } from '@aonida/cms/migrations'

/** Simple user grouping. Team membership has no relationship to CMS role assignments. */
export class Migration20261209110000_native_teams extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE public.cms_teams (
      id text PRIMARY KEY,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT cms_teams_name_nonempty CHECK (length(btrim(name)) BETWEEN 1 AND 120),
      CONSTRAINT cms_teams_description_length CHECK (length(description) <= 1000)
    );`)
    this.addSql('CREATE UNIQUE INDEX cms_teams_name_unique ON public.cms_teams (lower(name));')
    this.addSql(`CREATE TABLE public.cms_team_members (
      team_id text NOT NULL REFERENCES public.cms_teams (id) ON DELETE CASCADE,
      user_id text NOT NULL REFERENCES public.cms_users (user_id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (team_id, user_id)
    );`)
    this.addSql('CREATE INDEX cms_team_members_user_id_idx ON public.cms_team_members (user_id, team_id);')
  }
}
