import { Migration } from '@aonida/cms/migrations'

/** Tracks private files owned by durable content transfer jobs. */
export class Migration20261209232000_transfer_artifacts extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE cms_transfer_artifact (
      id uuid PRIMARY KEY,
      job_id uuid NOT NULL,
      owner_id text NOT NULL,
      storage_id text NOT NULL,
      storage_key text NOT NULL,
      purpose text NOT NULL CHECK (purpose IN ('input', 'output')),
      filename text NOT NULL,
      content_type text NOT NULL,
      size bigint NOT NULL CHECK (size > 0),
      expires_at timestamptz NOT NULL,
      CONSTRAINT cms_transfer_artifact_job_purpose_unique UNIQUE (job_id, purpose),
      CONSTRAINT cms_transfer_artifact_storage_key_unique UNIQUE (storage_id, storage_key)
    );`)
    this.addSql('CREATE INDEX cms_transfer_artifact_expiration ON cms_transfer_artifact (expires_at, id);')
  }
}
