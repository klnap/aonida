import { FieldType, Model, Module } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

export const sku = (options = {}) => text({ maxLength: 64, trim: true, case: 'upper', ...options })
export const catalog = Module({
  name: 'catalog',
  fields: [FieldType({ type: 'venueCode', dataType: 'string', referenceFree: true, searchText: true })],
  models: [Model.collection({
    name: 'venue', localization: 'none', lifecycle: { drafts: false, revisions: true },
    fields: {
      sku: sku({ unique: true, required: true }),
      code: { type: 'venueCode', validate: z.string().regex(/^V[0-9]+$/) },
    },
  })],
})
