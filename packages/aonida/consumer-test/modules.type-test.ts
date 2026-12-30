import { Notification, NotificationOverride } from 'aonida/notifications'
import { createApp, Config, editorialModule, Module, reviewsModule, type ModulePeers } from 'aonida'
import { z } from 'zod'

const reviews: typeof reviewsModule = editorialModule
const reviewsName: 'reviews' = reviews.name
void reviewsName

const inventory = Module({
  name: 'inventory',
  options: z.strictObject({
    stock: z.number().default(2),
    title: z
      .string()
      .transform((s) => s.length)
      .optional(),
  }),
  services: { repository: ({ options }) => ({ count: options.stock, length: options.title }) },
  api: ({ services }) => ({
    available: () => services.repository.count,
    titleLength: () => services.repository.length,
  }),
})
const payments = Module({ name: 'payments', options: z.strictObject({ apiKey: z.string() }) })
const loans = Module<ModulePeers<typeof inventory> & {
  calendar: { check(id: string): Promise<boolean> }
}>()({
  name: 'loans',
  modules: { required: ['inventory'], optional: ['calendar'] },
  api: ({ modules }) => ({
    available: () => modules.get('inventory').available(),
    check: (id: string) => modules.optional('calendar', (peer) => peer.check(id)),
    denied() {
      // @ts-expect-error not a declared dependency
      modules.has('payments')
    },
  }),
})
const database = { url: 'postgres://localhost/example' }
const config = Config({
  database,
  modules: [inventory, loans(), payments({ enabled: false })],
})
const app = await createApp(config)
const count: number = app.services.inventory.available()
const length: number | undefined = app.services.inventory.titleLength()
const result: boolean | undefined = await app.services.loans.check('a')
const maybe: number | undefined = app.services.inventory.available()
void [count, length, result, maybe]
const other = await createApp(
  Config({
    database,
    modules: [inventory({ stock: 5, title: 'Book', enabled: Math.random() > 0.5 })],
  }),
)
// @ts-expect-error use explicit services
app.modules
// @ts-expect-error native providers belong to execution context
app.auth
// @ts-expect-error conditional registrations may be disabled
other.services.inventory.available()
other.services.inventory?.available()
// @ts-expect-error separate registry
other.services.loans
// @ts-expect-error implementation not exposed
app.services.inventory.repository
// @ts-expect-error result is not any
app.services.inventory.available().unknown()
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
empty.services.inventory
// @ts-expect-error disabled facade is unavailable
app.services.payments.charge()
const disabled: undefined = app.services.payments
void disabled

const approvals = Module({
  name: 'approvals',
  permissions: { approve: 'Approve loans' },
  api: { approve: (loanId: string) => ({ loanId }) },
})
const host = await createApp(Config({ database, modules: [approvals] }))
const approved: string = host.services.approvals.approve('a').loanId
void approved
// @ts-expect-error object APIs preserve parameter types
host.services.approvals.approve(123)
// @ts-expect-error object APIs preserve result types
host.services.approvals.approve('a').unknown()

import { Operation } from 'aonida'
const availability = Operation.query({
  input: z.object({ id: z.string() }), output: z.object({ available: z.boolean() }),
  access: { permission: 'documents:read' }, run: ({ input }) => ({ available: input.id.length > 0 }),
})
const stock = Module({ name: 'stock', api: { availability, label: () => 'Stock' } })
const application = await createApp(Config({ database, modules: [stock] }))
const requiredOnly = Module<ModulePeers<typeof stock>>()({
  name: 'requiredOnly', modules: { required: ['stock'] },
  api: ({ modules }) => ({
    check: (id: string) => modules.get('stock').availability({ id }),
  }),
})
const optionalOnly = Module<ModulePeers<typeof stock>>()({
  name: 'optionalOnly', modules: { optional: ['stock'] },
  api: ({ modules }) => ({
    check: (id: string) => modules.optional('stock')?.availability({ id }),
  }),
})
const reporting = await createApp(Config({ database, modules: [stock, requiredOnly, optionalOnly] }))
const reported: boolean = (await reporting.services.requiredOnly.check('book')).available
const optionalReport: boolean | undefined = (await reporting.services.optionalOnly.check('book'))?.available
void [reported, optionalReport]
// @ts-expect-error service methods cannot accept an actor through execution options
reporting.services.stock.availability({ id: 'book' }, { actor: {} })
// @ts-expect-error no implicit service methods
reporting.services.stock.privateCount()
const stockApi = application.services.stock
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
  api: ({ options }) => ({ region: () => options.region }),
})
type Peers = ModulePeers<typeof calendar | typeof stock | typeof inventory>
const portable = Module<Peers>()({
  name: 'portable',
  modules: { required: ['stock'], optional: ['calendar'] },
  api: ({ modules }) => ({
    check: (id: string) => modules.get('stock').availability({ id }),
    region: () => modules.optional('calendar', peer => peer.region()),
    rejected() {
      // @ts-expect-error a type import does not declare a dependency
      modules.get('inventory')
      // @ts-expect-error imported operations retain their input contract
      modules.get('stock').availability({ id: 1 })
      // @ts-expect-error a configured provider never exposes its options
      modules.get('calendar').options
    },
  }),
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

const Exporters = Module({
  name: 'exporters',
  extensionPoints: { formats: z.strictObject({ name: z.string(), precision: z.number().default(2) }) },
  api: ({ contributions }) => ({
    sizes: (): number[] => contributions.formats.map(format => format.precision),
  }),
})
Config({ modules: [Exporters], extensions: [Exporters.extend({ formats: [{ name: 'sheet' }] })] })
// @ts-expect-error unknown extension point
Exporters.extend({ reports: [] })
// @ts-expect-error invalid contributor input
Exporters.extend({ formats: [{ name: 'sheet', precision: 'thin' }] })

const shipment = Notification({
  name: 'orders.shipped', category: 'orders', channels: ['inApp', 'email'],
  messageKey: 'modules.orders.shipped',
  validate: (input): input is { number: string } =>
    typeof input === 'object' && input !== null && 'number' in input && typeof input.number === 'string',
  email: { owner: 'module:orders', present: ({ data }) => ({ subject: data.number, preview: 'Sent', body: 'Sent' }) },
})
Module({ name: 'orders', notifications: [shipment] })
Module({ name: 'brand', notificationOverrides: [NotificationOverride(shipment, {
  owner: 'orders', channel: 'email', locale: 'pl',
  email: { owner: 'module:brand', present: ({ data }) => ({ subject: data.number, preview: 'Wysłano', body: 'Wysłano' }) },
})] })
NotificationOverride(shipment, {
  owner: 'orders', channel: 'email',
  // @ts-expect-error a presentation cannot change the event payload
  email: { owner: 'module:brand', present: ({ data }: { data: { number: number } }) => ({ subject: String(data.number), preview: 'Sent', body: 'Sent' }) },
})
