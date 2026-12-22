import type { NotificationDefinition } from './types.js'
import { notificationEmailContent } from './email-template.js'
export const nativeNotificationTypes: readonly NotificationDefinition[] = [
  { name: 'comment.mentioned', category: 'collaboration.mentions', channels: ['inApp', 'email'], optional: true,
    messageKey: 'notifications.messages.commentMentioned', validate: isEmptyNotification,
    email: { subject: ({ resource }) => notificationEmailContent('mention', resource).subject,
      render: ({ resource }) => notificationEmailContent('mention', resource).react } },
  { name: 'comment.reply', category: 'collaboration.replies', channels: ['inApp', 'email'], optional: true,
    messageKey: 'notifications.messages.commentReply', validate: isEmptyNotification,
    email: { subject: ({ resource }) => notificationEmailContent('reply', resource).subject,
      render: ({ resource }) => notificationEmailContent('reply', resource).react } },
  { name: 'job.succeeded', category: 'jobs.executions', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.jobSucceeded', validate: isEmptyNotification },
  { name: 'job.failed', category: 'jobs.executions', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.jobFailed', validate: isEmptyNotification },
]
function isNotificationObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isEmptyNotification(value: unknown): value is Readonly<Record<string, never>> {
  return isNotificationObject(value) && Object.keys(value).length === 0
}

/** Preserve persisted inbox type names without claiming the app's notifications module name. */
export function inboxNotifications(declare: typeof import('aonida/models/types').Module) {
  return declare({ name: 'inboxNotifications', notifications: nativeNotificationTypes })
}
