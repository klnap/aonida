import {
  api,
  auth,
  cache,
  email,
  events,
  importExport,
  jobs,
  locale,
  logger,
  media,
  modules,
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
  auth,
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
const peer = modules.get('external')
// @ts-expect-error unknown third-party API needs a declaration
peer.run()
await api.find({ model: 'dynamic' })
storage.use('dynamic')
if (importExport.available)
  await importExport.inspect({ filename: 'data.csv', bytes: new Uint8Array() })
// @ts-expect-error workers remain host-only
await jobs.processBatch()
void [amount, count, flag, doubled, invalid]

const identity = auth.actor
if (identity?.type === 'worker') {
  const initiator: string | undefined = identity.initiatedBy
  void initiator
  // @ts-expect-error a worker does not own administrator grants
  identity.superAdmin
}
const profileEmail: string | undefined = auth.user?.email
void profileEmail
// @ts-expect-error profile contains no authentication evidence
auth.user?.session
// @ts-expect-error immutable runtime identity
auth.actor = undefined
const given: string | undefined = auth.user?.firstName
void given

const partner: import('aonida').IdentityProvider = {
  async verify(request) { return request.headers.get('proof') ? 'test' : undefined },
  async session() { return undefined },
}
void partner
// @ts-expect-error a provider cannot mint a trusted actor
const mint: import('aonida').IdentityProvider['verify'] = async () => ({ superAdmin: true })
void mint
