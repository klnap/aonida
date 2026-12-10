import { Migration } from '@aonida/cms/migrations'

export class Migration20261209230000_notification_recipients extends Migration {
  override up(): void {
    this.addSql(`ALTER TABLE public.cms_notifications
      DROP CONSTRAINT fk_cms_notifications_recipient,
      ADD CONSTRAINT fk_cms_notifications_recipient FOREIGN KEY (recipient_id)
      REFERENCES public.cms_users (user_id) ON DELETE CASCADE;`)
    this.addSql(`ALTER TABLE public.cms_notification_preferences
      DROP CONSTRAINT fk_cms_notification_preferences_recipient,
      ADD CONSTRAINT fk_cms_notification_preferences_recipient FOREIGN KEY (recipient_id)
      REFERENCES public.cms_users (user_id) ON DELETE CASCADE;`)
  }
}
