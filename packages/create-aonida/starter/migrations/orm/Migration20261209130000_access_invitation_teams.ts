import { Migration } from '@aonida/cms/migrations'

/** Invitations can establish optional direct roles and memberships without introducing a second account workflow. */
export class Migration20261209130000_access_invitation_teams extends Migration {
  override up(): void {
    this.addSql(`ALTER TABLE public.cms_invitations
      ADD COLUMN team_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(team_ids) = 'array');`)
    this.addSql(`CREATE INDEX cms_invitations_pending_team_ids_idx ON public.cms_invitations USING gin (team_ids)
      WHERE status = 'pending';`)
  }
}
