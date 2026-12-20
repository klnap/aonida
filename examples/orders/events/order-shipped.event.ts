import { Event } from 'aonida'
import { z } from 'zod'

export const orderShipped = Event({
  name: 'orders.orderShipped',
  durable: true,
  schema: z.object({ orderId: z.string(), activityId: z.string() }),
})
