import { Notification } from 'aonida/notifications'
import { createApp, Config, Module, type ModulePeers, type ModuleServiceContext } from 'aonida'
import { z } from 'zod'

const inventory = Module({
  name: 'inventory',
  options: z.strictObject({
    stock: z.number().default(2),
    title: z
      .string()
      .transform((s) => s.length)
      .optional(),
  }),
  services: {
    available() { return this.options.stock },
    titleLength() { return this.options.title },
  },
})
const payments = Module({ name: 'payments', options: z.strictObject({ apiKey: z.string() }) })
type LoanContext = ModuleServiceContext<unknown, ModulePeers<typeof inventory> & {
  calendar: { check(id: string): Promise<boolean> }
}>
const loans = Module({
  name: 'loans',
  modules: { required: ['inventory'], optional: ['calendar'] },
  services: {
    available(this: LoanContext) { return this.module.get('inventory').available() },
    check(this: LoanContext, id: string) { return this.app.module.optional('calendar', peer => peer.check(id)) },
    denied() {
      // @ts-expect-error not a declared dependency
      this.module.has('payments')
    },
  },
})
const database = { url: 'postgres://localhost/example' }
const config = Config({
  database,
  modules: [inventory, loans(), payments({ enabled: false })],
})
const app = await createApp(config)
const count: number = app.module.get('inventory').available()
const length: number | undefined = app.module.get('inventory').titleLength()
const result: boolean | undefined = await app.module.optional('loans', (api) => api.check('a'))
const maybe: number | undefined = app.module.optional('inventory', (api) => api.available())
void [count, length, result, maybe]
const other = await createApp(
  Config({
    database,
    modules: [inventory({ stock: 5, title: 'Book', enabled: Math.random() > 0.5 })],
  }),
)
// @ts-expect-error separate registry
other.module.get('loans')
// @ts-expect-error implementation not exposed
app.module.get('inventory').repository
// @ts-expect-error result is not any
app.module.get('inventory').available().unknown()
// @ts-expect-error unknown option
inventory({ missing: true })
// @ts-expect-error invalid option type
inventory({ stock: '2' })
// @ts-expect-error nondefaultable definition
Config({ database, modules: [payments] })
// @ts-expect-error missing required option
payments()
// @ts-expect-error enabled needs credentials
payments({ enabled: true })
// @ts-expect-error private DI
app.container
const empty = await createApp(Config({ database }))
// @ts-expect-error a concrete empty application has no registered modules
empty.module.has('inventory')
// @ts-expect-error disabled facade is unavailable
app.module.get('payments').charge()
const disabled: undefined = app.module.optional('payments')
void disabled

const approvals = Module({
  name: 'approvals',
  permissions: { approve: 'Approve loans' },
  services: { approve: (loanId: string) => ({ loanId }) },
})
const host = await createApp(Config({ database, modules: [approvals] }))
const approved: string = host.module.get('approvals').approve('a').loanId
void approved
// @ts-expect-error object APIs preserve parameter types
host.module.get('approvals').approve(123)
// @ts-expect-error object APIs preserve result types
host.module.get('approvals').approve('a').unknown()

import { Operation } from 'aonida'
const availability = Operation.query({
  input: z.object({ id: z.string() }), output: z.object({ available: z.boolean() }),
  access: { permission: 'documents:read' }, run: ({ input }) => ({ available: input.id.length > 0 }),
})
const stock = Module({ name: 'stock', services: { availability, label: () => 'Stock' } })
const application = await createApp(Config({ database, modules: [stock] }))
const stockApi = application.module.get('stock')
const answer: boolean = (await stockApi.availability({ id: 'book' })).available
void answer
// @ts-expect-error input keeps its Zod contract
stockApi.availability({ id: 1 })
// @ts-expect-error output is not any
;(await stockApi.availability({ id: 'book' })).missing
// @ts-expect-error operation kind is mandatory
Operation({})

// External providers can require options that only the host knows.
const calendar = Module({
  name: 'calendar',
  options: z.strictObject({ region: z.string() }),
  services: { region() { return this.options.region } },
})
type Peers = ModulePeers<typeof calendar | typeof stock | typeof inventory>
type PortableContext = ModuleServiceContext<unknown, Pick<Peers, 'calendar' | 'stock'>>
const portable = Module({
  name: 'portable',
  modules: { required: ['stock'], optional: ['calendar'] },
  services: {
    check(this: PortableContext, id: string) { return this.module.get('stock').availability({ id }) },
    region(this: PortableContext) { return this.module.optional('calendar', peer => peer.region()) },
    rejected(this: PortableContext) {
      // @ts-expect-error a type import does not declare a dependency
      this.module.get('inventory')
      // @ts-expect-error imported operations retain their input contract
      this.module.get('stock').availability({ id: 1 })
      // @ts-expect-error a configured provider never exposes its options
      this.module.get('calendar').options
    },
  },
})
declare const consumer: ModulePeers<typeof portable>['portable']
const region: string | undefined = consumer.region()
const available: boolean = (await consumer.check('book')).available
void [available, region]
// @ts-expect-error the registration identity comes from the declaration
type Renamed = Peers['warehouse']

const renewed = Notification({
  name: 'loans.renewed', category: 'loans', channels: ['inApp'],
  messageKey: 'modules.loans.messages.renewed',
  validate: (value): value is { id: string } =>
    typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string',
})
Module({ name: 'loans', notifications: [renewed] })
function validateNotice(data: unknown) {
  if (!renewed.validate(data)) return
  // @ts-expect-error the validated identifier is a string
  const invalid: number = data.id
  return invalid
}
void validateNotice

function calculatePrice(quantity: number) {
  return quantity * 100
}

const pricing = Module({ name: 'pricing', services: { calculatePrice } })
const priceApp = await createApp(Config({ database, modules: [pricing] }))
const price: number = priceApp.module.get('pricing').calculatePrice(2)
// @ts-expect-error a registered standalone function preserves parameter types
priceApp.module.get('pricing').calculatePrice('2')
void price
