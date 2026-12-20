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
