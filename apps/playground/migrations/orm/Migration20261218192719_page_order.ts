import { Migration } from 'aonida/database/postgres'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261218192719_page_order extends Migration {
  override up(): void {
    this.addSql("create index \"ix_articles_page_order\" on \"articles_records\" (\"created_at\" DESC, \"id\" ASC);")
    this.addSql("create index \"ix_categories_page_order\" on \"categories\" (\"created_at\" DESC, \"id\" ASC);")
    this.addSql("create index \"ix_products_page_order\" on \"products\" (\"created_at\" DESC, \"id\" ASC);")
  }
}
