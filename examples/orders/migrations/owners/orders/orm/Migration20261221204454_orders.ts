import { Migration } from 'aonida/migrations'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261221204454_orders extends Migration {
  static readonly storageIdentities = {"order":"order","order_activity":"orderActivity"}
  override up(): void {
    this.addSql("create table \"order\" (\"id\" text not null, \"version\" int not null default 1, \"published_at\" timestamptz null, \"number\" text null, \"state\" text null default 'pending', \"created_at\" timestamptz not null default now(), \"updated_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("alter table \"order\" add constraint \"uq_order_number\" unique (\"number\");")
    this.addSql("create table \"order_activity\" (\"id\" text not null, \"version\" int not null default 1, \"order\" text null, \"message\" text null, \"created_at\" timestamptz not null default now(), \"updated_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("create index \"ix_order_activity_order\" on \"order_activity\" (\"order\");")
    this.addSql("create table \"order_revisions\" (\"id\" text not null, \"document_id\" text not null, \"status\" text not null default 'historical', \"base_version\" int null, \"locale\" text null, \"operation\" text not null, \"operation_id\" text null, \"version\" int not null, \"snapshot\" jsonb not null, \"created_at\" timestamptz not null default now(), primary key (\"id\"));")
    this.addSql("create index \"ix_order_revisions_document_created\" on \"order_revisions\" (\"document_id\", \"created_at\");")
    this.addSql("create index \"ix_order_revisions_locale\" on \"order_revisions\" (\"locale\") where locale IS NOT NULL;")
    this.addSql("create unique index \"uq_order_revisions_draft\" on \"order_revisions\" (\"document_id\") where status = 'draft' AND locale IS NULL;")
    this.addSql("create unique index \"uq_order_revisions_draft_locale\" on \"order_revisions\" (\"document_id\", \"locale\") where status = 'draft' AND locale IS NOT NULL;")
    this.addSql("alter table \"order_revisions\" add constraint \"order_revisions_document_id_order_id_fk\" foreign key (\"document_id\") references \"order\" (\"id\") on update no action on delete cascade;")
    this.addSql("CREATE TABLE \"public\".\"order_activity_order\" (status text NOT NULL CHECK (status IN ('draft','published')), field text NOT NULL, source_id text NOT NULL,\n      position integer NOT NULL CHECK (position >= 0), target_id text NOT NULL, source_locale text NOT NULL DEFAULT '',\n      PRIMARY KEY (status, field, source_id, position), UNIQUE (status, field, source_id, target_id));")
    this.addSql("CREATE INDEX ON \"public\".\"order_activity_order\" (target_id, status, source_id);")
    this.addSql("COMMENT ON TABLE \"public\".\"order_activity_order\" IS 'model-pair:1c22c2608d26373f6b65462106271820608a12c477dcffd2ce124dfd40790653';")
    this.addSql("LOCK TABLE \"public\".\"order_activity\" IN ACCESS EXCLUSIVE MODE;")
    this.addSql("DO $verify$ BEGIN IF NOT EXISTS (SELECT 1 FROM \"public\".\"order_activity\" WHERE \"order\" IS NOT NULL) THEN RETURN; END IF;\n        IF EXISTS (SELECT 1 FROM \"public\".\"order_activity\" s WHERE s.\"order\" IS NOT NULL AND NOT EXISTS\n        (SELECT 1 FROM \"public\".\"order\" t WHERE t.id=s.\"order\")) THEN\n        RAISE EXCEPTION 'Unresolved reference in order_activity.order'; END IF; END $verify$;")
    this.addSql("INSERT INTO \"public\".\"order_activity_order\" SELECT 'draft', 'order', id, 0, \"order\" FROM \"public\".\"order_activity\" WHERE \"order\" IS NOT NULL;")
    this.addSql("ALTER TABLE \"public\".\"order_activity\" RENAME TO \"order_activity_records\";")
    this.addSql("ALTER TABLE \"public\".\"order_activity_records\" DROP COLUMN \"order\";")
    this.addSql("CREATE VIEW \"public\".\"order_activity\" AS SELECT r.\"id\", r.\"version\", (SELECT target_id FROM \"public\".\"order_activity_order\" WHERE status = 'draft' AND field = 'order' AND source_id=r.id) AS \"order\", r.\"message\", r.\"created_at\", r.\"updated_at\" FROM \"public\".\"order_activity_records\" r;")
    this.addSql("COMMENT ON VIEW \"public\".\"order_activity\" IS 'model-pair:c0f21fc56c723de35cd6795f0172777e82c028400302ca58e9d06596ecc8895a';")
    this.addSql("DO $defaults$ DECLARE col record; BEGIN FOR col IN SELECT attname, pg_get_expr(adbin,adrelid) AS expr\n          FROM pg_attrdef JOIN pg_attribute ON attrelid=adrelid AND attnum=adnum WHERE adrelid='\"public\".\"order_activity_records\"'::regclass\n          LOOP EXECUTE format('ALTER VIEW \"public\".\"order_activity\" ALTER COLUMN %I SET DEFAULT %s',col.attname,col.expr); END LOOP; END $defaults$;")
    this.addSql("CREATE FUNCTION \"public\".\"order_activity_write\"() RETURNS trigger LANGUAGE plpgsql AS $write$ BEGIN\n          IF TG_OP='INSERT' THEN INSERT INTO \"public\".\"order_activity_records\" (\"id\",\"version\",\"message\",\"created_at\",\"updated_at\") VALUES (NEW.\"id\",NEW.\"version\",NEW.\"message\",NEW.\"created_at\",NEW.\"updated_at\");\n          ELSE UPDATE \"public\".\"order_activity_records\" SET \"version\"=NEW.\"version\",\"message\"=NEW.\"message\",\"created_at\"=NEW.\"created_at\",\"updated_at\"=NEW.\"updated_at\"\n            WHERE id=OLD.id AND updated_at=OLD.updated_at AND version=OLD.version;\n            IF NOT FOUND THEN RAISE EXCEPTION 'Concurrent document modification' USING ERRCODE='40001'; END IF;\n          END IF;\n          DELETE FROM \"public\".\"order_activity_order\" WHERE status = 'draft' AND field = 'order' AND source_id=NEW.id;\n          IF NEW.\"order\" IS NOT NULL THEN INSERT INTO \"public\".\"order_activity_order\" VALUES\n            ('draft', 'order',NEW.id,0,NEW.\"order\"); END IF;\n          RETURN NEW; END $write$;")
    this.addSql("CREATE TRIGGER write_record INSTEAD OF INSERT OR UPDATE ON \"public\".\"order_activity\" FOR EACH ROW EXECUTE FUNCTION \"public\".\"order_activity_write\"();")
    this.addSql("CREATE FUNCTION \"public\".\"order_activity_unlink\"() RETURNS trigger LANGUAGE plpgsql AS $unlink$ BEGIN\n      DELETE FROM \"public\".\"order_activity_order\" WHERE status='draft' AND source_id=OLD.id;\n      \n      RETURN OLD; END $unlink$;")
    this.addSql("CREATE TRIGGER unlink_record AFTER DELETE ON \"public\".\"order_activity_records\" FOR EACH ROW EXECUTE FUNCTION \"public\".\"order_activity_unlink\"();")
  }
}
