import { defineOperation, OperationError } from 'aonida'
import { z } from 'zod'
import { orderShipped } from '../events/order-shipped.event.js'

export const shipOrder = defineOperation({
  name: 'orders.shipOrder',
  input: z.object({ id: z.string().min(1) }),
  output: orderShipped.schema,
  access: { permission: 'orders:ship', humanOnly: true },
  async run({ input, app, ctx }) {
    const current = await ctx.documents.findById({ model: 'order', id: input.id })
    if (!current || current.state !== 'pending' || current.version === undefined)
      throw new OperationError('INVALID_OPERATION', 'Choose a pending order.')
    await ctx.documents.update({
      model: 'order', id: current.id, expectedVersion: current.version, data: { state: 'shipped' },
    })
    const activity = await app.api.create({
      model: 'orderActivity', data: { order: current.id, message: 'Order shipped' },
    })
    const payload = { orderId: current.id, activityId: activity.id }
    await app.events.emit(orderShipped, payload)
    return payload
  },
})
