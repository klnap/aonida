import { Migration } from '@aonida/cms/migrations'

export class Migration20261208020000_notifications extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE cms_notifications (
      id uuid PRIMARY KEY,
      recipient_id text NOT NULL,
      type text NOT NULL,
      category text NOT NULL,
      data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
      actor_id text,
      resource jsonb CHECK (resource IS NULL OR jsonb_typeof(resource) = 'object'),
      group_key text,
      idempotency_key text NOT NULL,
      created_at timestamptz NOT NULL,
      read_at timestamptz,
      CONSTRAINT uq_cms_notifications_recipient_idempotency UNIQUE (recipient_id, idempotency_key),
      CONSTRAINT fk_cms_notifications_recipient FOREIGN KEY (recipient_id) REFERENCES cms_administrators(user_id) ON DELETE CASCADE
    );`)
    this.addSql(`CREATE INDEX ix_cms_notifications_recipient_page ON cms_notifications (recipient_id, created_at DESC, id DESC);`)
    this.addSql(`CREATE INDEX ix_cms_notifications_recipient_category_page ON cms_notifications (recipient_id, category, created_at DESC, id DESC);`)
    this.addSql(`CREATE INDEX ix_cms_notifications_recipient_type_page ON cms_notifications (recipient_id, type, created_at DESC, id DESC);`)
    this.addSql(`CREATE INDEX ix_cms_notifications_unread ON cms_notifications (recipient_id, created_at DESC) WHERE read_at IS NULL;`)
    this.addSql(`CREATE INDEX ix_cms_notifications_retention ON cms_notifications (created_at);`)
    this.addSql(`CREATE TABLE cms_notification_preferences (
      recipient_id text NOT NULL,
      category text NOT NULL,
      channel text NOT NULL CHECK (channel IN ('inApp', 'email')),
      enabled boolean NOT NULL,
      PRIMARY KEY (recipient_id, category, channel),
      CONSTRAINT fk_cms_notification_preferences_recipient FOREIGN KEY (recipient_id) REFERENCES cms_administrators(user_id) ON DELETE CASCADE
    );`)
  }
}
