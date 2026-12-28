import { createHash } from 'node:crypto'
import type { DatabaseTransaction } from 'aonida/database'
import type { JsonValue } from 'aonida/models'
import type { NotificationEmailJobInput } from './types.js'
import type { ExtensionChannel } from './channel-types.js'

export const channelJobName = 'notifications.channel.deliver'

export async function enqueueChannel(jobs: NonNullable<DatabaseTransaction['jobs']>, input: NotificationEmailJobInput,
  occurrence: string, channel: ExtensionChannel) {
  const deliveryId = createHash('sha256').update(JSON.stringify([occurrence, input.recipientId, channel])).digest('hex')
  await jobs.enqueue({
    name: channelJobName, id: crypto.randomUUID(), scheduledAt: new Date().toISOString(), maxAttempts: 5,
    input: { ...input, deliveryId, channel } as JsonValue, idempotencyKey: 'notification:' + deliveryId,
  })
}
