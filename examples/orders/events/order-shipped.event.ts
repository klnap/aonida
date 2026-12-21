import { Event } from 'aonida'
import { z } from 'zod'

const schema = z.object({ orderId: z.string(), activityId: z.string() })

export const orderShipped: Event<z.output<typeof schema>> & { readonly name: 'orders.orderShipped' } = Event({
  name: 'orders.orderShipped',
  durable: true,
  schema,
})
