import { api, events, jobs, logger, modules, Event, Job, Model, Module, Operation, OperationError } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

const access = { permission: 'rentals:reserve', humanOnly: true } as const
const period = z.strictObject({
  start: z.iso.date(), end: z.iso.date(), orderId: z.string().min(1),
})
const request = period.extend({
  unitId: z.string().min(1), expectedVersion: z.number().int().positive(),
}).refine(value => value.start < value.end)
type Request = z.infer<typeof request>
const result = z.strictObject({ orderId: z.string(), unitId: z.string() })

const unit = Model.collection({
  name: 'rentalUnit', localization: 'none', allowExtensions: ['rentals'],
  fields: {
    code: text({ required: true, unique: true }),
    calendar: text({ required: true, defaultValue: '[]',
      access: { write: { operations: ['fleet.hold'] } } }),
  },
})

// Half-open dates. Competing writers must both check and version the same unit row.
const hold = Operation({
  name: 'fleet.hold', access: { permission: 'fleet:hold', humanOnly: true }, input: request,
  async run({ ctx, input }) {
    const current = await ctx.documents.findById({ model: 'rentalUnit', id: input.unitId })
    if (!current || current.version === undefined || typeof current.calendar !== 'string')
      throw new OperationError('BUSINESS_CONFLICT', 'Unit unavailable.')
    const calendar = z.array(period).parse(JSON.parse(current.calendar))
    if (calendar.some(p => p.start < input.end && input.start < p.end))
      throw new OperationError('BUSINESS_CONFLICT', 'Dates unavailable.')
    calendar.push({ orderId: input.orderId, start: input.start, end: input.end })
    await ctx.documents.update({
      model: 'rentalUnit', id: current.id, expectedVersion: current.version,
      data: { calendar: JSON.stringify(calendar) },
    })
  },
})
type Fleet = { hold(input: Request): Promise<void> }
export const fleet = Module({
  name: 'fleet', permissions: { hold: 'Hold a rental unit' }, models: [unit], operations: [hold],
  api: (): Fleet => ({ hold: input => api.execute(hold, input) }),
})

const order = Model.collection({
  name: 'rentalOrder', localization: 'none',
  fields: {
    number: text({ required: true, unique: true }),
    state: text({ required: true, defaultValue: 'pending',
      access: { write: { operations: ['rentals.reserve'] } } }),
  },
})
const reserved = Event({ name: 'rentals.reserved', durable: true, schema: result })
const prepare = Job({
  name: 'rentals.prepare', input: result,
  async run({ input }) { return { reference: input.orderId } },
})
export const reserve = Operation({
  name: 'rentals.reserve', input: request, output: result, access, management: true,
  idempotent: true, rateLimit: { limit: 30, window: 60 },
  async authorizeReplay({ documents, result }) {
    const current = await documents.findById({ model: 'rentalOrder', id: result.orderId })
    return current?.state === 'reserved' &&
      !!await documents.findById({ model: 'rentalUnit', id: result.unitId })
  },
  async run({ ctx, input }) {
    const current = await ctx.documents.findById({ model: 'rentalOrder', id: input.orderId })
    if (current?.state !== 'pending')
      throw new OperationError('BUSINESS_CONFLICT', 'Choose a pending order.')
    await ctx.documents.update({ model: 'rentalOrder', id: current.id,
      expectedVersion: input.expectedVersion, data: { state: 'reserved' } })
    await (modules.get('fleet') as Fleet).hold(input)
    await ctx.history.append({ resource: { model: 'rentalOrder', id: current.id }, action: 'reserved' })
    const payload = { orderId: current.id, unitId: input.unitId }
    await events.emit(reserved, payload)
    await jobs.enqueue(prepare.name, payload)
    return payload
  },
})
export const rentals = Module({
  name: 'rentals', modules: { required: ['fleet'] }, models: [order],
  extensions: [{ model: 'rentalUnit', fields: { pickupPoint: text() } }],
  permissions: { 'reserve': 'Reserve a unit' },
  operations: [reserve], jobs: [prepare], events: [reserved],
  subscriptions: [() => events.on(reserved, ({ eventId }) => {
    logger({ level: 'info', event: 'rentals.reserved', component: 'rentals', eventId })
  }, { id: 'rentals.logReservation' })],
})
