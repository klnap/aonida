import { Migration } from '@aonida/cms/migrations'

/** Brings the original framework baseline up to the media storage already installed by the Playground SQL journal. */
export class Migration20261209231000_media_storage extends Migration {
  override up(): void {
    this.addSql('ALTER TABLE media_objects ADD COLUMN IF NOT EXISTS object_key text;')
    this.addSql('UPDATE media_objects SET object_key = id WHERE object_key IS NULL;')
    this.addSql('ALTER TABLE media_objects ALTER COLUMN object_key SET NOT NULL;')
    this.addSql('ALTER TABLE media_objects ADD COLUMN IF NOT EXISTS upload_intent jsonb;')
    this.addSql('CREATE INDEX IF NOT EXISTS media_objects_storage_object_key ON media_objects (storage, object_key);')
    this.addSql(`CREATE TABLE IF NOT EXISTS media_renditions (
      model text NOT NULL,
      asset_id text NOT NULL,
      rendition_id text NOT NULL,
      storage text NOT NULL,
      object_key text NOT NULL,
      state text NOT NULL,
      kind text NOT NULL,
      recipe jsonb NOT NULL,
      created_at timestamptz NOT NULL,
      file jsonb,
      CONSTRAINT media_renditions_model_asset_rendition_pk PRIMARY KEY (model, asset_id, rendition_id)
    );`)
    this.addSql('CREATE INDEX IF NOT EXISTS media_renditions_storage_object_key ON media_renditions (storage, object_key);')
    this.addSql('CREATE INDEX IF NOT EXISTS media_renditions_asset ON media_renditions (model, asset_id, created_at DESC, rendition_id);')
  }
}
