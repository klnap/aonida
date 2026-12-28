export type NotificationDeliverySchema = 'aonida_notifications' | 'public'

/** Native owner migration statements. The schema is a closed internal choice. */
export function notificationDeliverySchemaStatements(schema: NotificationDeliverySchema): readonly string[] {
  return [
    `ALTER TABLE "${schema}".cms_notification_preferences DROP CONSTRAINT IF EXISTS cms_notification_preferences_channel_check`,
    `ALTER TABLE "${schema}".cms_notification_preferences ADD CONSTRAINT cms_notification_preferences_channel_check
      CHECK (channel IN ('inApp', 'email', 'sms') OR channel ~ '^[a-z][a-z0-9-]{0,62}:[a-z][a-z0-9-]{0,62}$')`,
    `CREATE TABLE "${schema}".cms_notification_deliveries (
      delivery_id text NOT NULL CHECK (delivery_id ~ '^[0-9a-f]{64}$'),
      channel text NOT NULL CHECK (channel IN ('email', 'sms') OR channel ~ '^[a-z][a-z0-9-]{0,62}:[a-z][a-z0-9-]{0,62}$'),
      attempt_id uuid NOT NULL,
      state text NOT NULL CHECK (state IN ('skipped', 'accepted', 'delivered', 'retryable', 'terminal', 'unknown')),
      attempts integer NOT NULL CHECK (attempts >= 0),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (delivery_id, channel)
    )`,
  ]
}
