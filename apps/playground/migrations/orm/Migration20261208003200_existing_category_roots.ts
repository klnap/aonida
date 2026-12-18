import { Migration } from 'aonida/migrations'

export class Migration20261208003200_existing_category_roots extends Migration {
  override up(): void {
    this.addSql("INSERT INTO cms_hierarchy_settings (model) VALUES ('categories') ON CONFLICT (model) DO NOTHING;")
    this.addSql(`INSERT INTO cms_hierarchy_nodes (model, locale, stage, document_id, parent_id, mpath, sibling_rank)
      SELECT 'categories', '', 'draft', id, NULL, id::ltree, (row_number() OVER (ORDER BY created_at, id) - 1)::integer
      FROM categories ON CONFLICT (model, locale, stage, document_id) DO NOTHING;`)
    this.addSql(`INSERT INTO cms_hierarchy_nodes (model, locale, stage, document_id, parent_id, mpath, sibling_rank)
      SELECT 'categories', '', 'published', id, NULL, id::ltree, (row_number() OVER (ORDER BY created_at, id) - 1)::integer
      FROM categories WHERE published_at IS NOT NULL ON CONFLICT (model, locale, stage, document_id) DO NOTHING;`)
  }
}
