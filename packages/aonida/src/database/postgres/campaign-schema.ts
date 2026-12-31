export const campaignTables = ['cms_release_member', 'cms_release_checkpoint']

export function campaignSchema(schema: 'public' | 'aonida_publication') {
  return [
    // Older workers cannot schedule a campaign or substitute ordinary working entries.
    `ALTER TABLE ${schema}.cms_content_release ADD COLUMN campaign_count integer NOT NULL DEFAULT 0
      CHECK (campaign_count BETWEEN 0 AND 100),
      ADD CONSTRAINT campaign_draft CHECK (campaign_count = 0 OR (status = 'draft' AND entries = '[]'::jsonb))`,
    `CREATE TABLE ${schema}.cms_release_member (
      id uuid PRIMARY KEY, release_id uuid NOT NULL REFERENCES ${schema}.cms_content_release(id),
      model text NOT NULL, document_id text NOT NULL, scope text NOT NULL CHECK (scope IN ('document','shared','locale')),
      locale text NOT NULL DEFAULT '', CHECK ((scope = 'locale') = (locale <> '')),
      version integer NOT NULL CHECK (version > 0), discarded boolean NOT NULL DEFAULT false
    )`,
    `CREATE UNIQUE INDEX cms_release_member_scope ON ${schema}.cms_release_member
      (release_id, model, document_id, scope, locale) WHERE NOT discarded`,
    `CREATE INDEX cms_release_member_identity ON ${schema}.cms_release_member
      (model, document_id) WHERE NOT discarded`,
    `CREATE TABLE ${schema}.cms_release_checkpoint (
      member_id uuid NOT NULL REFERENCES ${schema}.cms_release_member(id), version integer NOT NULL CHECK (version > 0),
      author text NOT NULL, snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY (member_id, version)
    )`,
  ]
}
