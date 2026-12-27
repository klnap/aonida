import {
  api,
  cache,
  email,
  events,
  importExport,
  jobs,
  locale,
  logger,
  media,
  module,
  notifications,
  rateLimit,
  storage,
  tags,
  workflows,
  Operation,
} from 'aonida'
import { media as mediaField } from 'aonida/fields'
import { z } from 'zod'

void [
  mediaField,
  email,
  events,
  locale,
  logger,
  media,
  notifications,
  rateLimit,
  tags,
  workflows,
]
const { get, remember } = cache
const item = await get<{ price: number }>('item')
const amount: number | undefined = item?.price
const count: number = await remember('count', { ttl: 60 }, async () => 42)
const flag: boolean = await remember('flag', () => true)
// @ts-expect-error a generic result cannot silently become any
item?.missing
// @ts-expect-error overloads preserve the loader return type
const invalid: string = await remember('count', async () => 1)
const operation = Operation.mutation({
  name: 'catalog.double',
  input: z.number(),
  access: { permission: 'documents:read' },
  run: ({ input }) => 2 * input,
})
const doubled: number = await api.execute(operation, 2)
// @ts-expect-error the schema requires a number
await api.execute(operation, '2')
const peer = module.get('external')
// @ts-expect-error unknown third-party API needs a declaration
peer.run()
await api.find({ model: 'dynamic' })
storage.use('dynamic')
if (importExport.available)
  await importExport.inspect({ filename: 'data.csv', bytes: new Uint8Array() })
// @ts-expect-error workers remain host-only
await jobs.processBatch()
void [amount, count, flag, doubled, invalid]

const identity = module.get('auth').current()
if (identity?.type === 'worker') {
  const initiator: string | undefined = identity.initiatedBy
  void initiator
  // @ts-expect-error a worker does not own administrator grants
  identity.superAdmin
}
const profileEmail: string | undefined = module.get('auth').getUser()?.email
void profileEmail
// @ts-expect-error profile contains no authentication evidence
module.get('auth').getUser()?.session
// @ts-expect-error immutable runtime identity
module.get('auth').actor = undefined
const given: string | undefined = module.get('auth').getUser()?.firstName
void given

const partner: import('aonida').IdentityProvider = {
  async verify(request) { return request.headers.get('proof') ? 'test' : undefined },
  async session() { return undefined },
}
void partner
// @ts-expect-error a provider cannot mint a trusted actor
const mint: import('aonida').IdentityProvider['verify'] = async () => ({ superAdmin: true })
void mint

const lookup = Operation.query({
  input: z.object({ limit: z.string().default('2').transform(Number) }),
  output: z.object({ ids: z.array(z.string()), next: z.string().nullable() })
    .transform(({ ids, next }) => ({ ids: ids.map(Number), next })),
  access: { permission: 'documents:read' },
  async run({ input }) {
    const limit: number = input.limit
    return { ids: [String(limit)], next: null }
  },
})
const page = await api.execute(lookup, {})
const ids: number[] = page.ids
const next: string | null = page.next
// @ts-expect-error the parsed limit is not a wire value
await api.execute(lookup, { limit: 1 })
// @ts-expect-error callers receive transformed IDs
const rawIds: string[] = page.ids
void [ids, next, rawIds]

const decision = z.discriminatedUnion('approved', [
  z.object({ approved: z.literal(true), id: z.string() }),
  z.object({ approved: z.literal(false), reason: z.string() }),
])
const contract = {
  input: z.object({ note: z.string().optional() }),
  output: decision,
  access: { permission: 'documents:read' },
} as const
// @ts-expect-error successful decisions must identify the approved record
Operation.mutation({ ...contract, run: async () => ({ approved: true }) })
// @ts-expect-error rejection reasons must be text
Operation.mutation({ ...contract, run: () => ({ approved: false, reason: 1 }) })

const decide = Operation.mutation({
  ...contract,
  async run({ input }) {
    return input.note
      ? { approved: true as const, id: input.note }
      : { approved: false as const, reason: 'Missing note' }
  },
})
const resolved = await api.execute(decide, {})
if (resolved.approved) {
  const id: string = resolved.id
  // @ts-expect-error only rejected decisions include a reason
  resolved.reason
  void id
}

const authServices = module.get('auth')
await authServices.getUser()
await authServices.getSession()
// @ts-expect-error login requires credentials
await authServices.login()
