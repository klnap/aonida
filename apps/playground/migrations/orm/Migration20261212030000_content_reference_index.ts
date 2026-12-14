import { Migration } from 'aonida/migrations'

/** Scalar, owner-neutral reverse-reference projection. Reindex existing model data explicitly after applying. */
export class Migration20261212030000_content_reference_index extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE IF NOT EXISTS content_reference_index (
      source_model text NOT NULL,
      source_id text NOT NULL,
      target_model text NOT NULL,
      target_id text NOT NULL,
      path text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('relationship','link','media')),
      weak boolean NOT NULL DEFAULT false,
      stage text NOT NULL CHECK (stage IN ('draft','published')),
      scope text NOT NULL CHECK (scope IN ('shared','localized')),
      locale text NOT NULL DEFAULT '',
      media_kind text CHECK (media_kind IS NULL OR media_kind IN ('visual','image','video')),
      trashed boolean NOT NULL DEFAULT false,
      CONSTRAINT content_reference_index_pkey PRIMARY KEY (source_model,source_id,target_model,target_id,path,kind,stage,scope,locale)
    );`)
    this.addSql('CREATE INDEX IF NOT EXISTS ix_content_reference_target ON content_reference_index (target_model,target_id,stage,locale,weak,trashed,source_model,source_id);')
    this.addSql('CREATE INDEX IF NOT EXISTS ix_content_reference_source ON content_reference_index (source_model,source_id,stage,scope,locale);')
    this.addSql(`CREATE TABLE IF NOT EXISTS content_reference_index_state (
      model text PRIMARY KEY,
      fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
      indexed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );`)
  }
}
