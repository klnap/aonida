import { dispatch } from './dispatch.js'
import { events, jobs, Job, Operation, OperationError } from 'aonida'
import { z } from 'zod'
import { orderShipped } from '../events/order-shipped.event.js'

export const prepareDispatch = Job({
  name: 'orders.prepareDispatch',
  input: orderShipped.schema,
  async run({ input, ctx }) {
    // Replace this local result with an idempotent downstream request using ctx.idempotencyKey.
    return { dispatchReference: input.activityId, execution: ctx.executionId }
  },
})

export const shipOrder = Operation.mutation({
  name: 'orders.shipOrder',
  input: z.strictObject({ id: z.string().min(1), expectedVersion: z.number().int().positive(), dispatch: dispatch.optional() }),
  output: orderShipped.schema,
  access: { permission: 'orders:ship', humanOnly: true },
  management: true,
  rateLimit: { limit: 30, window: 60 },
  idempotent: true,
  async authorizeReplay({ documents, result }) {
    const order = await documents.findById({ model: 'order', id: result.orderId })
    const entry = await documents.findById({ model: 'orderActivity', id: result.activityId })
    return order?.state === 'shipped' && entry?.order === result.orderId
  },
  async run({ input, ctx }) {
    const current = await ctx.documents.findById({ model: 'order', id: input.id })
    if (!current || current.state !== 'pending')
      throw new OperationError('BUSINESS_CONFLICT', 'Choose a pending order.')
    await ctx.documents.update({
      model: 'order', id: current.id, expectedVersion: input.expectedVersion, data: { state: 'shipped' },
    })
    const shipment = input.dispatch
    const message = shipment
      ? ['Order shipped', shipment.date, shipment.method, shipment.reference, shipment.packages + ' package(s)', shipment.note].filter(Boolean).join(' · ')
      : 'Order shipped'
    const activity = await ctx.documents.create({
      model: 'orderActivity', data: { order: current.id, message },
    })
    await ctx.history.append({ resource: { model: 'order', id: current.id }, action: 'shipped' })
    const payload = { orderId: current.id, activityId: activity.id }
    await events.emit(orderShipped, payload)
    await jobs.enqueue(prepareDispatch.name, payload)
    return payload
  },
})
