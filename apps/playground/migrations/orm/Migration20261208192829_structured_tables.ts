import { Migration } from '@aonida/database-postgres'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261208192829_structured_tables extends Migration {
  override up(): void {
    this.addSql("alter table \"articles\" add \"module_table\" jsonb null;")
    this.addSql("alter table \"articles_published\" add \"module_table\" jsonb null;")
    this.addSql("alter table \"articles_locales\" add \"module_table\" jsonb null;")
    this.addSql("alter table \"articles_locales_published\" add \"module_table\" jsonb null;")
    this.addSql("alter table \"products\" add \"specifications\" jsonb null;")
    this.addSql("alter table \"products_published\" add \"specifications\" jsonb null;")
    this.addSql("alter table \"products\" add \"material_composition\" jsonb null;")
    this.addSql("alter table \"products_published\" add \"material_composition\" jsonb null;")
    this.addSql("alter table \"products_locales\" add \"size_chart\" jsonb null;")
    this.addSql("alter table \"products_locales_published\" add \"size_chart\" jsonb null;")
  }
}
