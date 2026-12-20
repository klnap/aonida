import { createApp, defineConfig, defineModule } from 'aonida'
import { z } from 'zod'

const inventory = defineModule({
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
    length: () => services.repository.length,
  }),
})
const payments = defineModule({ name: 'payments', options: z.strictObject({ apiKey: z.string() }) })
const loans = defineModule<{
  inventory: { available(): number }
  calendar: { check(id: string): Promise<boolean> }
}>()({
  name: 'loans',
  modules: { required: ['inventory'], optional: ['calendar'] },
  api: ({ modules, app }) => ({
    available: () => modules.get('inventory').available(),
    check: (id: string) => app.modules.optional('calendar', (peer) => peer.check(id)),
    denied() {
      // @ts-expect-error not a declared dependency
      modules.has('payments')
    },
  }),
})
const database = { url: 'postgres://localhost/example' }
const config = defineConfig({
  database,
  modules: [inventory, loans(), payments({ enabled: false })],
})
const app = await createApp(config)
const count: number = app.modules.get('inventory').available()
const length: number | undefined = app.modules.get('inventory').length()
const result: boolean | undefined = await app.modules.optional('loans', (api) => api.check('a'))
const maybe: number | undefined = app.modules.optional('inventory', (api) => api.available())
void [count, length, result, maybe]
const other = await createApp(
  defineConfig({
    database,
    modules: [inventory({ stock: 5, title: 'Book', enabled: Math.random() > 0.5 })],
  }),
)
// @ts-expect-error separate registry
other.modules.get('loans')
// @ts-expect-error implementation not exposed
app.modules.get('inventory').repository
// @ts-expect-error result is not any
app.modules.get('inventory').available().unknown()
// @ts-expect-error unknown option
inventory({ missing: true })
// @ts-expect-error invalid option type
inventory({ stock: '2' })
// @ts-expect-error nondefaultable definition
defineConfig({ database, modules: [payments] })
// @ts-expect-error missing required option
payments()
// @ts-expect-error enabled needs credentials
payments({ enabled: true })
// @ts-expect-error private DI
app.container
const empty = await createApp(defineConfig({ database }))
// @ts-expect-error a concrete empty application has no registered modules
empty.modules.has('inventory')
// @ts-expect-error disabled facade is unavailable
app.modules.get('payments').charge()
const disabled: undefined = app.modules.optional('payments')
void disabled
