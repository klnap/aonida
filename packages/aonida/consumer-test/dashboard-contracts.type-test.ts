import { defineDashboardExtension, defineWidget } from 'aonida/dashboard'

function dashboardConsumer() {
  const widget = defineWidget({
    id: 'notes', zone: 'document.after',
    component: ({ context }) => {
      const stage: 'draft' | 'published' | undefined = context.stage
      // @ts-expect-error a widget need not be attached to a document
      const documentId: string = context.documentId
      void [stage, documentId]
      return null
    },
  })
  const extension = defineDashboardExtension({ id: 'editor', module: 'catalog', widgets: [widget] })
  const module: 'catalog' = extension.module
  const zone: 'document.after' = widget.zone
  void [module, zone]
}

void dashboardConsumer
