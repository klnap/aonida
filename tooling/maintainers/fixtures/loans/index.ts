import { Module, Model, Operation, OperationError, api, type ModulePeers } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

export const inventory = Module({
  name: 'inventory',
  api: { available: () => true },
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
      if (rollback) throw new OperationError('BUSINESS_CONFLICT', 'Fixture rollback.')
      return { approved: true }
    },
  })
}

export const calendar = Module({
  name: 'calendar',
  api: { label: () => 'Loan calendar' },
})

export const loans = Module<ModulePeers<typeof inventory | typeof calendar>>()({
  name: 'loans', models: [loan],
  modules: { required: ['inventory'], optional: ['calendar'] },
  permissions: { statistics: 'Read loan statistics', approve: 'Approve loans' },
  dashboardTranslations: { en: { count: 'Loan count' } },
  api: ({ modules }) => ({
    available: () => modules.get('inventory').available(),
    calendarLabel: () => modules.optional('calendar')?.label(),
    statistics: Operation.query({
      management: true, input: z.strictObject({}), output: z.number(),
      access: { permission: 'loans:statistics' },
      run: () => api.count({ model: 'loan' }),
    }),
    approve: decision(false),
    rollback: decision(true),
    privateMarker: () => 'AONIDA_LOANS_SERVER_ONLY_68J',
  }),
})

export default loans
