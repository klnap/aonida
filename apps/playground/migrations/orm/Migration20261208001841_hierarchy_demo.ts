import { Migration } from 'aonida/migrations'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261208001841_hierarchy_demo extends Migration {
  override up(): void {
    this.addSql("create table \"products\" (\"id\" text not null, \"version\" int not null default 1, \"published_at\" timestamptz null, \"code\" text null, \"price\" double precision null, \"images\" jsonb null, \"created_at\" timestamptz not null default now(), \"updated_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("alter table \"products\" add constraint \"uq_products_code\" unique (\"code\");")
    this.addSql("create table \"products_categories_relations\" (\"source_id\" text not null, \"target_id\" text not null, \"position\" int not null, primary key (\"source_id\", \"target_id\"));")
    this.addSql("create index \"ix_products_categories_relations_target\" on \"products_categories_relations\" (\"target_id\");")
    this.addSql("alter table \"products_categories_relations\" add constraint \"uq_products_categories_relations_position\" unique (\"source_id\", \"position\");")
    this.addSql("create table \"products_locales\" (\"id\" text not null, \"published_at\" timestamptz null, \"parent_id\" text not null, \"locale\" text not null, \"title\" text null, \"slug\" text null, \"created_at\" timestamptz not null default now(), \"updated_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("alter table \"products_locales\" add constraint \"uq_products_locales_parent_locale\" unique (\"parent_id\", \"locale\");")
    this.addSql("alter table \"products_locales\" add constraint \"uq_products_locales_slug\" unique (\"locale\", \"slug\");")
    this.addSql("create table \"products_locales_published\" (\"id\" text not null, \"published_at\" timestamptz null, \"parent_id\" text not null, \"locale\" text not null, \"title\" text null, \"slug\" text null, \"created_at\" timestamptz not null default now(), \"updated_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("alter table \"products_locales_published\" add constraint \"uq_products_locales_published_parent_locale\" unique (\"parent_id\", \"locale\");")
    this.addSql("alter table \"products_locales_published\" add constraint \"uq_products_locales_published_slug\" unique (\"locale\", \"slug\");")
    this.addSql("create table \"products_published\" (\"id\" text not null, \"version\" int not null default 1, \"published_at\" timestamptz null, \"code\" text null, \"price\" double precision null, \"images\" jsonb null, \"created_at\" timestamptz not null default now(), \"updated_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("alter table \"products_published\" add constraint \"uq_products_published_code\" unique (\"code\");")
    this.addSql("create table \"products_published_categories_relations\" (\"source_id\" text not null, \"target_id\" text not null, \"position\" int not null, primary key (\"source_id\", \"target_id\"));")
    this.addSql("create index \"ix_products_published_categories_relations_target\" on \"products_published_categories_relations\" (\"target_id\");")
    this.addSql("alter table \"products_published_categories_relations\" add constraint \"uq_products_published_categories_relations_position\" unique (\"source_id\", \"position\");")
    this.addSql("create table \"products_revisions\" (\"id\" text not null, \"document_id\" text not null, \"status\" text not null default 'historical', \"base_version\" int null, \"locale\" text null, \"operation\" text not null, \"operation_id\" text null, \"version\" int not null, \"snapshot\" jsonb not null, \"created_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("create index \"ix_products_revisions_document_created\" on \"products_revisions\" (\"document_id\", \"created_at\");")
    this.addSql("create index \"ix_products_revisions_locale\" on \"products_revisions\" (\"locale\") where locale IS NOT NULL;")
    this.addSql("CREATE UNIQUE INDEX uq_products_revisions_draft ON products_revisions (document_id) WHERE status = 'draft' AND locale IS NULL;")
    this.addSql("CREATE UNIQUE INDEX uq_products_revisions_draft_locale ON products_revisions (document_id, locale) WHERE status = 'draft' AND locale IS NOT NULL;")
    this.addSql("alter table \"categories_locales\" add \"slug\" text null;")
    this.addSql("alter table \"categories_locales_published\" add \"slug\" text null;")
    this.addSql("alter table \"products_categories_relations\" add constraint \"products_categories_relations_source_id_products_id_fk\" foreign key (\"source_id\") references \"products\" (\"id\") on update no action on delete cascade;")
    this.addSql("alter table \"products_categories_relations\" add constraint \"products_categories_relations_target_id_categories_id_fk\" foreign key (\"target_id\") references \"categories\" (\"id\") on update no action on delete no action;")
    this.addSql("alter table \"products_locales\" add constraint \"products_locales_parent_id_products_id_fk\" foreign key (\"parent_id\") references \"products\" (\"id\") on update no action on delete cascade;")
    this.addSql("alter table \"products_locales_published\" add constraint \"products_locales_published_parent_id_products_id_fk\" foreign key (\"parent_id\") references \"products\" (\"id\") on update no action on delete cascade;")
    this.addSql("alter table \"products_published_categories_relations\" add constraint \"products_published_categories_relations_source_id_products_publ\" foreign key (\"source_id\") references \"products_published\" (\"id\") on update no action on delete cascade;")
    this.addSql("alter table \"products_published_categories_relations\" add constraint \"products_published_categories_relations_target_id_categories_id\" foreign key (\"target_id\") references \"categories\" (\"id\") on update no action on delete no action;")
    this.addSql("alter table \"products_revisions\" add constraint \"products_revisions_document_id_products_id_fk\" foreign key (\"document_id\") references \"products\" (\"id\") on update no action on delete cascade;")
  }
}
