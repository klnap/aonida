import { Migration } from '@aonida/database-postgres'

export class Migration20261208000000_hierarchy extends Migration {
  override async up(): Promise<void> {
    this.addSql(`CREATE EXTENSION IF NOT EXISTS ltree WITH SCHEMA public;`)
    this.addSql(`CREATE TABLE cms_hierarchy_settings (
      model text PRIMARY KEY,
      mode text NOT NULL DEFAULT 'global' CHECK (mode IN ('global', 'per-locale')),
      version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );`)
    this.addSql(`CREATE TABLE cms_hierarchy_nodes (
      model text NOT NULL,
      locale text NOT NULL DEFAULT '',
      stage text NOT NULL CHECK (stage IN ('draft', 'published')),
      document_id text NOT NULL,
      parent_id text,
      mpath ltree NOT NULL,
      sibling_rank integer NOT NULL CHECK (sibling_rank >= 0),
      icon text,
      PRIMARY KEY (model, locale, stage, document_id),
      CHECK (parent_id IS DISTINCT FROM document_id)
    );`)
    this.addSql('CREATE INDEX cms_hierarchy_nodes_mpath_gist ON cms_hierarchy_nodes USING gist (mpath);')
    this.addSql('CREATE INDEX cms_hierarchy_nodes_parent_rank ON cms_hierarchy_nodes (model, locale, stage, parent_id, sibling_rank, document_id);')
  }
}
