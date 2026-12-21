import { DashboardExtension, Widget } from 'aonida/dashboard'

function dashboardConsumer() {
  const widget = Widget({
    id: 'notes', zone: 'document.after',
    component: ({ context }) => {
      const stage: 'draft' | 'published' | undefined = context.stage
      // @ts-expect-error a widget need not be attached to a document
      const documentId: string = context.documentId
      void [stage, documentId]
      return null
    },
  })
  const extension = DashboardExtension({ id: 'editor', module: 'catalog', widgets: [widget] })
  const module: 'catalog' = extension.module
  const zone: 'document.after' = widget.zone
  void [module, zone]
}

void dashboardConsumer

async function tagConsumer(api: import('aonida').AppAPI, actor: unknown) {
  const command: import('aonida').TagCommand = { action:'list', pagination: { limit: 10 } }
  const { results: tags } = await api.tags(command,{ actor })
  const filter: import('aonida').TagFilter = { ids:tags.map(tag => tag.id), match:'all', includeDescendants:true }
  await api.find({ model:'articles',tags:filter },{ actor })
  // @ts-expect-error a full replacement requires evidence from a previous read
  await api.tags({ action:'replace',model:'articles',documentId:'example',ids:[] },{ actor })
}
void tagConsumer

import { Operation } from 'aonida'
import { z } from 'zod'

const quote = Operation({
  name: 'stock.quote', access: { permission: 'documents:read' }, management: true,
  input: z.strictObject({ quantity: z.string().transform(Number) }),
  output: z.object({ units: z.number() }),
  run: ({ input }) => ({ units: input.quantity, internal: true }),
})

async function quoteConsumer(client: import('aonida/dashboard').DashboardClient, api: import('aonida').AppAPI) {
  const request = { quantity: '3' }
  const receipt = await client.execute<typeof quote>('stock.quote', request)
  const units: number = receipt.units
  const local: number = (await api.execute(quote, request)).units
  type Args = Parameters<typeof client.execute<typeof quote>>
  const inputIsString: { quantity: number } extends Args[1] ? false : true = true
  const onlyPublicKeys: keyof typeof receipt extends 'units' ? true : false = true
  const stableName: 'stock.other' extends Args[0] ? false : true = true
  return { units, local, inputIsString, onlyPublicKeys, stableName }
}
void quoteConsumer
