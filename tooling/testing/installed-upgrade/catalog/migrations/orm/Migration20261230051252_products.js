import { Migration } from 'aonida/migrations'

export class Migration20261230051252_products extends Migration {
  static storageIdentities = { product: 'product' }

  up() {
    this.addSql(`create table "product" (
      "id" text primary key, "version" int not null default 1, "title" text null,
      "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now()
    )`)
  }
}
