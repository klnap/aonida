import { Migration } from 'aonida/migrations'

/** Adds expiring session-scoped editor presence; document versions remain authoritative for writes. */
export class Migration20261212010000_editor_presence extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE public.cms_editor_presence (
      model text NOT NULL,
      document_id text NOT NULL,
      actor_id text NOT NULL,
      session_id text NOT NULL,
      client_id uuid NOT NULL,
      actor jsonb NOT NULL,
      locale text,
      field_path jsonb,
      activity text NOT NULL CHECK (activity = 'editing'),
      updated_at timestamptz NOT NULL,
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (model, document_id, session_id, client_id),
      CHECK (expires_at > updated_at)
    );`)
    this.addSql('CREATE INDEX cms_editor_presence_document_expiry_idx ON public.cms_editor_presence (model, document_id, expires_at);')
    this.addSql('CREATE INDEX cms_editor_presence_expiry_idx ON public.cms_editor_presence (expires_at);')
  }
}
