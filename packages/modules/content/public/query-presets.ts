import type { PublicQueryField, PublicQuerySchema } from '@aonida/sdk/contracts'
import type { CompiledField, CompiledSchema } from "aonida/models/schema"
import { isPublicContentFilterField, isPublicContentProjectionField, isPublicContentSortField, publicSearchFields } from './plan.js'

export interface Preset {
  id: string
  name: string
  source: string
  variables: string
  groupId: string | null
  isFavorite: boolean
  version: number
  createdAt: string
  updatedAt: string
}
export interface PresetGroup { id: string; name: string; version: number }
export interface PresetLibrary { presets: Preset[]; groups: PresetGroup[] }
export interface PresetStore {
  installation(): Promise<string>
  read(actor: string): Promise<PresetLibrary>
  update(actor: string, change: (library: PresetLibrary) => PresetLibrary): Promise<PresetLibrary>
}
export type { PublicQueryField, PublicQuerySchema } from '@aonida/sdk/contracts'
export interface QueryPlaygroundData extends PresetLibrary { schema: PublicQuerySchema }

const filterableScalarTypes = new Set(['text', 'textarea', 'identifier', 'number', 'bigInteger', 'decimal', 'checkbox', 'select', 'date', 'datetime'])

export function publicQuerySchema(schema: CompiledSchema, cursor: boolean, localization: { readonly locales: readonly string[]; readonly defaultLocale?: string } = { locales: [] }): PublicQuerySchema {
  const exposed = new Set(schema.models.filter(model => model.contentPublic).map(model => model.id))
  const fields = (items: readonly CompiledField[], inList = false): PublicQueryField[] => items.flatMap(field => {
    if (!isPublicContentProjectionField(schema, field)) return []
    return [{ name: field.name, type: field.type, dataType: field.dataType, ...(field.resultType ? { resultType: field.resultType } : {}), localized: field.localized, required: field.required,
      nullable: !!field.nullable && !(field.type === 'relationship' && field.hasMany || field.type === 'group' && !inList),
      filterable: isPublicContentFilterField(schema, field),
      filter: (filterableScalarTypes.has(field.type) || field.type === 'relationship' && !field.hasMany)
        ? (field.content?.filter ?? []).filter(operator => field.type !== 'relationship' || ['equals', 'notEquals', 'in', 'exists'].includes(operator)) : [],
      sort: isPublicContentSortField(field),
      ...(field.type === 'richText' ? { toc: true as const } : {}),
      ...(field.type === 'select' && field.options ? { options: field.options.map(option => option.value) } : {}),
      ...(field.columns ? { columns: field.columns.map(column => ({ name: column.name, label: typeof column.label === 'string' ? column.label : column.name,
        type: column.type as import('@aonida/sdk/contracts').PublicTableColumnType, dataType: column.dataType, required: column.required,
        ...(column.min !== undefined ? { min: column.min } : {}), ...(column.max !== undefined ? { max: column.max } : {}),
        ...(column.minLength !== undefined ? { minLength: column.minLength } : {}), ...(column.maxLength !== undefined ? { maxLength: column.maxLength } : {}),
        ...(column.options ? { options: column.options.map(option => option.value) } : {}) })) } : {}),
      ...(field.allowedColumnTypes ? { allowedColumnTypes: field.allowedColumnTypes } : {}),
      ...(field.type === 'table' ? { maxColumns: field.maxColumns ?? 100, maxRows: field.maxRows ?? 1000 } : {}),
      ...(field.hasMany ? { hasMany: true } : {}),
      ...(field.type === 'relationship' && field.relationTo ? { relationTo: field.relationTo } : {}),
      ...(field.fields ? { fields: fields(field.fields, inList || field.type === 'array') } : {}),
      ...(field.blocks ? { blocks: field.blocks.map(block => ({ id: block.id, fields: fields(block.fields, true) })).filter(block => block.fields.length) } : {}),
      ...(field.content?.media ? { media: field.content.media } : {}) }]
  })
  return { locales: localization.locales, ...(localization.defaultLocale ? { defaultLocale: localization.defaultLocale } : {}), cursor, models: schema.models.filter(model => exposed.has(model.id)).map(model => {
    const searchFields = publicSearchFields(model).map(entry => entry.path)
    const hierarchyFields: PublicQueryField[] = [
      ...(model.path ? [{ name: 'path', type: 'text', dataType: 'string', localized: true, required: false,
        nullable: true, filterable: true, filter: ['equals'], sort: true, hierarchyOperation: 'path' as const }] : []),
      ...(model.hierarchy ? [
      { name: 'parent', type: 'relationship', dataType: 'relationship', localized: false, required: false, nullable: true,
        filterable: false, filter: [], sort: false, relationTo: model.id, hierarchyOperation: 'parent' as const },
      { name: 'children', type: 'relationship', dataType: 'relationship', localized: false, required: false, nullable: false,
        filterable: false, filter: [], sort: false, relationTo: model.id, hasMany: true, hierarchyOperation: 'children' as const },
      { name: 'ancestors', type: 'relationship', dataType: 'relationship', localized: false, required: false, nullable: false,
        filterable: false, filter: [], sort: false, relationTo: model.id, hasMany: true, hierarchyOperation: 'ancestors' as const },
      { name: 'descendants', type: 'relationship', dataType: 'relationship', localized: false, required: false, nullable: false,
        filterable: false, filter: [], sort: false, relationTo: model.id, hasMany: true, hierarchyOperation: 'descendants' as const },
      ] : []),
    ]
    return { id: model.id, single: model.singleton, publishing: model.publishing, lifecycle: { drafts: model.lifecycle.drafts, revisions: model.lifecycle.revisions }, localization: model.localization,
      ...(model.hierarchy ? { hierarchy: true as const } : {}), ...(model.orderable ? { orderable: true as const } : {}), ...(model.path ? { path: model.path } : {}),
      fields: [...fields(model.fields), ...(model.hierarchy ? schema.models.filter(source => source.contentPublic).flatMap(source => source.fields.filter(candidate =>
        candidate.type === 'relationship' && candidate.relationTo === model.id && candidate.inverse && candidate.content?.public
      ).map(candidate => ({
        name: candidate.inverse!, type: 'relationship', dataType: 'relationship', localized: false, required: false,
        nullable: false, filterable: false, filter: [], sort: false, relationTo: source.id, hasMany: true,
        hierarchyScope: 'subtree' as const,
      }))) : []), ...hierarchyFields], search: searchFields.length > 0, searchFields }
  }) }
}
