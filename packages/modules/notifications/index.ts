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

// In-app definitions have no email callback that can narrow the accepted data.
type InAppNotice<T> = NotificationDefinition<T> & { readonly channels: readonly 'inApp'[]; readonly email?: never }

/** Module helper for a serializable notification contract. The app validates every field at registration and send. */
export function Notification<T>(definition: InAppNotice<T>): NotificationDefinition<T> & { readonly email?: never }
export function Notification<T>(definition: NotificationDefinition<T>): NotificationDefinition<T>
export function Notification<T>(definition: NotificationDefinition<T>): NotificationDefinition<T> {
  return definition
}
export { localizedEmail, renderNotificationEmail } from './localized-email.js'
export type { EmailPresentation, LocalizedEmail } from './localized-email.js'
