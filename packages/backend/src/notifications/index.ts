export { NotificationRegistry, createNotificationAPI } from './registry.js'
export type { NotificationAPI } from './registry.js'
export type {
  NotificationChannel, NotificationDefinition, NotificationPage, NotificationPreference, NotificationQuery,
  NotificationRecord, NotificationResource, NotificationSendInput, NotificationTypeInfo,
  StoredNotificationInput,
} from './types.js'

/** Module helper for a serializable notification contract. Runtime validates every field at registration and send. */
export function defineNotification<T>(definition: import('./types.js').NotificationDefinition<T>): import('./types.js').NotificationDefinition<T> {
  return definition
}
