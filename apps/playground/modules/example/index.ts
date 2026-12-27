import { api, Model, Module } from 'aonida'
import { table, text, textarea } from 'aonida/fields'
import type { LocalAPI } from 'aonida'
import { CalloutFeature } from './rich-text.js'
export { CalloutFeature, CalloutNode } from './rich-text.js'

const ExampleRecord = Model({
  name: 'example-records',
  localization: 'none',
  schema: { name: text() },
})

export const Hero = {
  id: 'hero',
  label: 'Hero',
  icon: 'media',
  summary: ['title'],
  fields: { title: text(), description: textarea() },
} as const

export const Example = Module({
  name: 'example',
  dashboardTranslations: { en: { callout: { title: 'Callout', group: 'Custom' }, navigation: { reference: 'Module reference' } } },
  models: [ExampleRecord],
  services: { findRecord: (id: string) => api.findById({ model: ExampleRecord.id, id }) },
  searchableFields: [{ model: 'articles', fields: ['layout.hero.description'] }],
  blocks: [Hero],
  richTextFeatures: [CalloutFeature],
  extensions: [{ model: 'articles', fields: {
    subtitle: text({ localized: true, trackChanges: false }).optional(),
    moduleTable: table({ columns: [{ name: 'amount', type: 'number', label: 'Amount' }] }).optional(),
  } }],
  hooks: [{
    model: 'articles',
    beforeCreate({ data }) {
      if (typeof data.title !== 'string' || data.subtitle !== undefined) return
      return { ...data, subtitle: `${data.title} — example module` }
    },
  }],
})

/** Example of a trusted module operation: one content mutation, one namespaced activity record. */
export async function renameExampleRecord(api: LocalAPI, id: string, name: string) {
  return api.update({
    model: ExampleRecord.id,
    id,
    data: { name },
    context: { action: 'example.record.rename', source: 'local-api' },
  })
}
