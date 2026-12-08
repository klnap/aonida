import { table } from '@aonida/cms'
import type { Block, Collection, LocalAPI, Module } from '@aonida/cms'
import { CalloutFeature } from './rich-text.js'
export { CalloutFeature, CalloutNode } from './rich-text.js'

const ExampleRecord: Collection = {
  id: 'example-records',
  localization: 'none',
  fields: [{ name: 'name', type: 'text' }],
}

export const Hero: Block = {
  id: 'hero',
  label: 'Hero',
  icon: 'media',
  summary: ['title'],
  fields: [
    { name: 'title', type: 'text' },
    { name: 'description', type: 'textarea' },
  ],
}

export const Example: Module = {
  id: 'example',
  dashboardTranslations: { en: { callout: { title: 'Callout', group: 'Custom' }, navigation: { reference: 'Module reference' } } },
  models: [ExampleRecord],
  searchableFields: [{ model: 'articles', fields: ['layout.hero.description'] }],
  fields: [{ type: 'color', dataType: 'string', referenceFree: true }],
  blocks: [Hero],
  richTextFeatures: [CalloutFeature],
  extensions: [{ model: 'articles', fields: [
    { name: 'subtitle', type: 'text', localized: true, trackChanges: false },
    table({ name: 'moduleTable', columns: [{ name: 'amount', type: 'number', label: 'Amount' }] }),
  ] }],
  hooks: [{
    model: 'articles',
    beforeCreate({ data }) {
      if (typeof data.title !== 'string' || data.subtitle !== undefined) return
      return { ...data, subtitle: `${data.title} — example module` }
    },
  }],
}

/** Example of a trusted module operation: one content mutation, one namespaced activity record. */
export async function renameExampleRecord(api: LocalAPI, id: string, name: string) {
  return api.update({
    model: ExampleRecord.id,
    id,
    data: { name },
    context: { action: 'example.record.rename', source: 'local-api' },
  })
}
