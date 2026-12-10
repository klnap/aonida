import { Migration } from '@aonida/cms/migrations'

/** Adds the optional project default used by newly created schedules. */
export class Migration20261209213000_scheduling_settings extends Migration {
  override up(): void {
    this.addSql('ALTER TABLE cms_project_settings ADD COLUMN default_scheduling_time_zone text NULL;')
  }
}
