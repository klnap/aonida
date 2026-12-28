export { NotificationOverride } from './overrides.js'
export type { EmailOverride } from './overrides.js'
import type { NotificationDefinition } from './types.js'
export { NotificationRegistry, createNotificationAPI } from './registry.js'
export type { ChannelDefinition, DeliveryAttempt, DeliveryIdentity, DeliveryStatus, DeliveryState, ExtensionChannel, TransportChannel } from './channel-types.js'
export type { NotificationAPI } from './registry.js'
export { createNotificationEmailDelivery, createNotificationEmailJob } from './email-delivery.js'
export type {
  NotificationChannel, NotificationDefinition, NotificationPage, NotificationPreference, NotificationQuery,
  NotificationRecord, NotificationResource, NotificationSendInput, NotificationTypeInfo,
  StoredNotificationInput, NotificationEmailDelivery, NotificationEmailEnqueueInput, NotificationEmailJobInput, NotificationEmailRecipient, NotificationEmailTemplate,
} from './types.js'

import { checkedTemplate } from './overrides.js'

/** Narrow at authoring time and guard the erased module boundary at render time. */
export function Notification<T extends Readonly<Record<string, unknown>>>(definition: NotificationDefinition<T>):
  Omit<NotificationDefinition, 'validate'> & Pick<NotificationDefinition<T>, 'validate'> {
  const { email, ...contract } = definition
  return email ? { ...contract, email: checkedTemplate(definition.validate, email) } : contract
}
export { localizedEmail, renderNotificationEmail } from './localized-email.js'
export type { EmailPresentation, LocalizedEmail } from './localized-email.js'
