CREATE TABLE media_renditions (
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
);
CREATE INDEX media_renditions_storage_object_key ON media_renditions (storage, object_key);
CREATE INDEX media_renditions_asset ON media_renditions (model, asset_id, created_at DESC, rendition_id);
