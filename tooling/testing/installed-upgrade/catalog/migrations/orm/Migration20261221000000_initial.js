import { Migration } from 'aonida/migrations'

export class Initial extends Migration {
  up() {
    this.addSql('CREATE TABLE catalog_stock(id serial PRIMARY KEY)')
  }
}
