import { Migration } from '@aonida/cms/migrations'

export class Migration20261208010000_document_identifiers extends Migration {
  override up(): void {
    this.addSql(`LOCK TABLE categories, categories_published, products, products_published,
      categories_revisions, products_revisions, operation_logs IN ACCESS EXCLUSIVE MODE;`)
    this.addSql(`DO $$
      DECLARE relation text;
      DECLARE conflict boolean;
      BEGIN
        FOREACH relation IN ARRAY ARRAY['categories', 'categories_published', 'products', 'products_published'] LOOP
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE code IS NULL OR length(code) > 128 OR code !~ ''^[a-z0-9]+(-[a-z0-9]+)*$'')', relation) INTO conflict;
          IF conflict THEN RAISE EXCEPTION 'Missing or noncanonical identifier in %; resolve before migrating', relation; END IF;
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I GROUP BY code HAVING count(*) > 1)', relation) INTO conflict;
          IF conflict THEN RAISE EXCEPTION 'Duplicate identifier in %; resolve before migrating', relation; END IF;
        END LOOP;
        FOREACH relation IN ARRAY ARRAY['categories', 'products'] LOOP
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I d JOIN %I p USING (code) WHERE d.id <> p.id)', relation, relation || '_published') INTO conflict;
          IF conflict THEN RAISE EXCEPTION 'Identifier used by different draft and published documents in %', relation; END IF;
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE snapshot ? ''code'' AND (snapshot ? ''identifier'' OR jsonb_typeof(snapshot -> ''code'') <> ''string'' OR length(snapshot ->> ''code'') > 128 OR snapshot ->> ''code'' !~ ''^[a-z0-9]+(-[a-z0-9]+)*$''))', relation || '_revisions') INTO conflict;
          IF conflict THEN RAISE EXCEPTION 'Conflicting or noncanonical revision identifier in %', relation; END IF;
        END LOOP;
      END;
    $$;`)
    for (const table of ['categories', 'categories_published', 'products', 'products_published']) {
      this.addSql(`ALTER TABLE "${table}" RENAME COLUMN "code" TO "identifier";`)
      this.addSql(table.startsWith('products')
        ? `ALTER TABLE "${table}" RENAME CONSTRAINT "uq_${table}_code" TO "uq_${table}_identifier";`
        : `ALTER TABLE "${table}" ADD CONSTRAINT "uq_${table}_identifier" UNIQUE ("identifier");`)
    }
    for (const model of ['categories', 'products']) {
      this.addSql(`UPDATE "${model}_revisions"
        SET snapshot = (snapshot - 'code') || jsonb_build_object('identifier', snapshot -> 'code')
        WHERE snapshot ? 'code';`)
    }
    this.addSql(`UPDATE operation_logs
      SET changed_fields = array_replace(changed_fields, 'code', 'identifier'),
          changes = CASE WHEN jsonb_typeof(changes) = 'array' THEN (
            SELECT coalesce(jsonb_agg(CASE WHEN entry -> 'path' = '[{"type":"field","name":"code"}]'::jsonb
              THEN jsonb_set(entry, '{path,0,name}', '"identifier"'::jsonb, false) ELSE entry END ORDER BY ordinal), '[]'::jsonb)
            FROM jsonb_array_elements(changes) WITH ORDINALITY AS item(entry, ordinal)
          ) ELSE changes END
      WHERE resource_type = 'document' AND resource_model IN ('categories', 'products')
        AND ('code' = ANY(changed_fields) OR changes @> '[{"path":[{"type":"field","name":"code"}]}]'::jsonb);`)
  }
}
