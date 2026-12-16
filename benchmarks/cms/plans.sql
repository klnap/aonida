-- Run with psql -XAt -v ON_ERROR_STOP=1 against the isolated 100k fixtures.
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON)
SELECT * FROM product WHERE slug='p0099999';
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON)
SELECT slug, title, count(*) OVER () AS total FROM product WHERE segment='rare' ORDER BY slug LIMIT 10;
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON)
SELECT slug FROM product ORDER BY slug OFFSET 99990 LIMIT 10;
\if :aonida
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON)
SELECT to_jsonb(p) AS parent_row FROM product AS p
WHERE NOT EXISTS (SELECT 1 FROM aonida_content.content_trash t WHERE t.model='product' AND t.document_id=p.id)
ORDER BY p.slug ASC, p.id ASC LIMIT 10 OFFSET 99990;
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON)
SELECT to_jsonb(p) AS parent_row FROM (
  SELECT p.* FROM product AS p
  WHERE NOT EXISTS (SELECT 1 FROM aonida_content.content_trash t WHERE t.model='product' AND t.document_id=p.id)
  ORDER BY p.slug ASC, p.id ASC LIMIT 10 OFFSET 99990
) AS p ORDER BY p.slug ASC, p.id ASC;
\endif
