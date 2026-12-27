import { FieldType, Model, Module } from 'aonida'

// A reusable declaration can set policy without adding options to Model.
const accessionType = FieldType({
  type: 'accessionNumber',
  dataType: 'string',
  referenceFree: true,
  searchText: true,
  validate(field) {
    if (field.localized) throw new Error('An accession number identifies the object across translations.')
  },
  validateValue(value) {
    if (typeof value !== 'string' || !/^AT-[0-9]{6}$/.test(value))
      return { key: 'modules.atlas.invalidAccession' }
    return undefined
  },
})

export function accessionNumber(options: { readonly immutable?: boolean } = {}) {
  return { type: accessionType.type, localized: false, unique: true, immutable: options.immutable ?? true }
}

export const Artifact = Model({
  name: 'artifacts',
  schema: { accession: accessionNumber() },
  search: { fields: ['accession'] },
})

export default Module({ name: 'atlas', fields: [accessionType], models: [Artifact] })
