-- Separate logical asset identity from provider-owned binary identity.
ALTER TABLE media_objects ADD COLUMN object_key text;
UPDATE media_objects SET object_key = id WHERE object_key IS NULL;
ALTER TABLE media_objects ALTER COLUMN object_key SET NOT NULL;
CREATE INDEX media_objects_storage_object_key ON media_objects (storage, object_key);
