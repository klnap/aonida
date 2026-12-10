import type { NotificationDefinition } from './types.js'
export const nativeNotificationTypes: readonly NotificationDefinition[] = [
  { name: 'comment.mentioned', category: 'collaboration.mentions', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.commentMentioned', validate: isEmptyNotification },
  { name: 'comment.reply', category: 'collaboration.replies', channels: ['inApp'], optional: true,
    messageKey: 'notifications.messages.commentReply', validate: isEmptyNotification },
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
