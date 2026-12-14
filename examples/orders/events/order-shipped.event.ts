import { defineEvent } from 'aonida'
import { z } from 'zod'

export const orderShipped = defineEvent({
  name: 'orders.orderShipped',
  durable: true,
  schema: z.object({ orderId: z.string(), activityId: z.string() }),
})
