-- Run with psql -X -v owner=public -v revisions=articles_revisions.
-- A candidate still requires validation against the historical model schema.
-- Never use current fields to fill gaps or discard either original revision ID.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH evidence AS (
  SELECT id, document_id, version, operation, operation_id, scope, locale,
         jsonb_typeof(snapshot) AS shape,
         count(*) OVER batch AS entries,
         count(*) FILTER (WHERE scope = 'shared' AND locale IS NULL
           AND jsonb_typeof(snapshot) = 'object') OVER batch AS shared_rows,
         count(*) FILTER (WHERE scope = 'locale' AND locale IS NOT NULL
           AND jsonb_typeof(snapshot) = 'object') OVER batch AS locale_rows,
         count(*) OVER (PARTITION BY document_id, version) AS version_rows
    FROM :"owner".:"revisions"
    WINDOW batch AS (PARTITION BY document_id, version, operation, operation_id)
)
SELECT id, document_id, version, locale, CASE
  WHEN operation = 'unpublish' THEN 'missing_unpublish_content'
  WHEN shape IS DISTINCT FROM 'object' THEN 'invalid_snapshot'
  WHEN scope = 'document' AND locale IS NULL AND version_rows = 1 THEN 'document_candidate'
  WHEN entries = 2 AND version_rows = 2 AND shared_rows = 1 AND locale_rows = 1 THEN 'paired_candidate'
  WHEN scope = 'shared' THEN 'unresolved_locale'
  WHEN scope = 'locale' THEN 'unresolved_shared'
  ELSE 'ambiguous_history'
END AS assessment
FROM evidence ORDER BY document_id, version, id;
COMMIT;
