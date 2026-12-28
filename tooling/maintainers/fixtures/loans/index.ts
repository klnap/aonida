import { Module, Model, Operation, OperationError, api, auth, modules, type ModulePeers, type ModuleResolver } from 'aonida'
import { Notification } from 'aonida/notifications'
import { text } from 'aonida/fields'
import { z } from 'zod'

export const shipment = Notification({
  name: 'inventory.shipped', category: 'inventory', channels: ['inApp', 'email'],
  messageKey: 'modules.inventory.shipped',
  validate: (input): input is { number: string } =>
    typeof input === 'object' && input !== null && 'number' in input && typeof input.number === 'string',
  email: {
    owner: 'module:inventory',
    present: ({ data }) => ({ subject: 'Shipped ' + data.number, preview: 'Shipped', body: 'Dispatched' }),
  },
})

export const inventory = Module({
  notifications: [shipment],
  name: 'inventory',
  models: [Model({
    name: 'reservation', localization: 'none',
    schema: { loanId: text({ required: true }) },
  })],
  api: {
    available: () => true,
    reserve: async (loanId: string) => {
      await api.create({ model: 'reservation', data: { loanId } })
      return auth.actor?.id
    },
  },
})

const loan = Model({
  name: 'loan', localization: 'none',
  schema: {
    title: text({ required: true }),
    decision: text({
      required: false,
      defaultValue: 'pending', validate: z.enum(['pending', 'approved']),
      access: { write: { operations: ['loans.approve', 'loans.rollback'] } },
    }),
  },
})

function decision(rollback: boolean) {
  return Operation.mutation({
    management: true,
    input: z.strictObject({ id: z.string().min(1), expectedVersion: z.number().int().positive() }),
    output: z.object({ approved: z.boolean() }),
    access: { permission: 'loans:approve', humanOnly: true },
    async run({ ctx, input }) {
      const resource = { model: 'loan', id: input.id }
      const current = await ctx.documents.findById(resource)
      if (current?.decision !== 'pending') throw new OperationError('BUSINESS_CONFLICT', 'Loan unavailable.')
      await ctx.documents.update({ ...resource, expectedVersion: input.expectedVersion, data: { decision: 'approved' } })
      const actor = await peers.get('inventory').reserve(input.id)
      if (actor !== ctx.actor.id) throw new OperationError('BUSINESS_CONFLICT', 'Actor changed.')
      if (rollback) throw new OperationError('BUSINESS_CONFLICT', 'Fixture rollback.')
      return { approved: true }
    },
  })
}

export const calendar = Module({
  name: 'calendar',
  api: { label: () => 'Loan calendar' },
})

type Peers = ModulePeers<typeof inventory | typeof calendar>
const peers = modules as ModuleResolver<Peers>

export const loans = Module<Peers>()({
  name: 'loans', models: [loan],
  modules: { required: ['inventory'], optional: ['calendar'] },
  permissions: { statistics: 'Read loan statistics', approve: 'Approve loans' },
  dashboardTranslations: { en: { count: 'Loan count' } },
  api: {
    available: () => peers.get('inventory').available(),
    calendarLabel: () => peers.optional('calendar')?.label(),
    statistics: Operation.query({
      management: true, input: z.strictObject({}), output: z.number(),
      access: { permission: 'loans:statistics' },
      run: () => api.count({ model: 'loan' }),
    }),
    approve: decision(false),
    rollback: decision(true),
    privateMarker: () => 'AONIDA_LOANS_SERVER_ONLY_68J',
  },
})

export default loans
