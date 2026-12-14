import { allowsPublicMedia, resolvePublicMediaUrl } from './media-delivery.js'
import { normalizeAssetUsage } from '../../media/usage.js'
import type { AssetUsage } from '../../media/usage.js'
import { isSafeRichTextUrl, parseContentLink } from '../rich-text/url.js'
import { extractTableOfContents, headingLevel, isHeadingAnchor, normalizeHeadingAnchors } from '../rich-text/heading-anchors.js'
import type { CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { AppDefinition, RichTextFeatureDefinition } from 'aonida/models/types'
import type { JsonValue } from 'aonida/models'
import type { ContentAssetDeliveryRecord, ContentQuery, ContentReadSession } from './database.js'
import { ContentError, CONTENT_QUERY_LIMITS } from './types.js'
import type { ContentProjection } from './types.js'
import { evaluateComputedFields } from '../computation.js'

type View = Pick<ContentQuery, 'locale' | 'draft'>
type JsonObject = { readonly [name: string]: JsonValue }
type Reference = { model: string; id: string }
const referenceKey = (model: string, id: string) => JSON.stringify([model, id])
const docNodes = new Set(['doc', 'paragraph', 'text', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem',
  'hardBreak', 'horizontalRule', 'codeBlock', 'taskList', 'taskItem', 'table', 'tableRow', 'tableCell', 'tableHeader'])
const simpleMarks = new Set(['bold', 'italic', 'strike', 'underline', 'code'])
const mediaFields = ['id', 'url', 'mimeType', 'width', 'height', 'size', 'duration', 'alt', 'caption', 'poster', 'framing']

export function createPublicProjection(schema: CompiledSchema, session: ContentReadSession,
  options: AppDefinition['contentAPI'], features: readonly RichTextFeatureDefinition[]) {
  const models = new Map(schema.models.filter(model => model.contentPublic).map(model => [model.id, model]))
  const publicUrl = options?.publicMediaUrl
  const mediaModels = new Map(schema.models.filter(model => allowsPublicMedia(model, options)).map(model => [model.id, model]))
  const links = new Map<string, { model: CompiledModel; view: View; ids: Set<string> }>()
  const media = new Map<string, { model: CompiledModel; ids: Set<string> }>()
  const visible = new Map<string, ReadonlySet<string>>()
  const assets = new Map<string, ContentAssetDeliveryRecord>()
  const deliveries = new Map<string, string | undefined>()
  const richTextFeatures = new Map(features.flatMap(feature => feature.publicContent ? [[feature.name, feature.publicContent] as const] : []))
  let expanded = 0

  function scopeKey(model: string, view: View): string {
    return JSON.stringify([model, view.locale ?? null, view.draft])
  }

  function link(value: string, view: View, collecting: boolean): string | null {
    if (!isSafeRichTextUrl(value)) return null
    const ref = parseContentLink(value)
    if (!ref) return value
    const model = models.get(ref.model)
    if (!model || model.upload) return null
    const key = scopeKey(model.id, view)
    if (!collecting) return visible.get(key)?.has(ref.id) ? value : null
    const group = links.get(key) ?? { model, view, ids: new Set<string>() }
    group.ids.add(ref.id)
    links.set(key, group)
    return null
  }

  function projectTable(value: JsonValue, field: NonNullable<ContentProjection['fields'][number]['field']>, view: View, collecting: boolean): JsonValue {
    if (!record(value) || !Array.isArray(value.rows)) return value
    const dynamicColumns = Array.isArray(value.columns) ? value.columns : []
    const linkColumns = new Set<string>()
    for (const column of field.columns ?? []) if (column.type === 'link') linkColumns.add(column.name)
    for (const column of dynamicColumns) if (record(column) && column.type === 'link' && typeof column.id === 'string') linkColumns.add(column.id)
    const fixedColumns = field.columns?.map(column => ({
      name: column.name,
      label: typeof column.label === 'string' ? column.label : column.name,
      type: column.type,
      dataType: column.dataType,
      required: column.required,
      ...(column.min !== undefined ? { min: column.min } : {}), ...(column.max !== undefined ? { max: column.max } : {}),
      ...(column.minLength !== undefined ? { minLength: column.minLength } : {}), ...(column.maxLength !== undefined ? { maxLength: column.maxLength } : {}),
      ...(column.options ? { options: column.options.map(option => option.value) } : {}),
    }))
    if (!linkColumns.size) return fixedColumns ? { ...value, columns: fixedColumns } : value
    const rows = value.rows.map(row => {
      if (!record(row) || !record(row.cells)) return row
      const cells = { ...row.cells }
      for (const id of linkColumns) if (typeof cells[id] === 'string') cells[id] = link(cells[id] as string, view, collecting)
      return { ...row, cells }
    })
    return { ...value, ...(fixedColumns ? { columns: fixedColumns } : {}), rows }
  }

  function requestMedia(ref: Reference): void {
    const model = mediaModels.get(ref.model)
    if (!publicUrl || !model?.upload) return
    const group = media.get(model.id) ?? { model, ids: new Set<string>() }
    group.ids.add(ref.id)
    media.set(model.id, group)
  }

  function mediaUrl(ref: Reference): string | undefined {
    const key = referenceKey(ref.model, ref.id)
    if (!assets.has(key)) return undefined
    if (!deliveries.has(key)) deliveries.set(key, resolvePublicMediaUrl(publicUrl, ref, assets.get(key)))
    return deliveries.get(key)
  }

  function publicUsage(value: JsonValue, expected: string | undefined, names: readonly string[], collecting: boolean): JsonValue {
    if (value === null || !publicUrl) return null
    let usage: AssetUsage
    try { usage = normalizeAssetUsage(value) }
    catch (error) { throw new Error('Stored asset usage is invalid', { cause: error }) }
    if (expected !== undefined && usage.model !== expected) return null
    const ref = { model: usage.model, id: usage.assetId }
    if (collecting) {
      requestMedia(ref)
      if (usage.poster && names.includes('poster')) requestMedia({ model: usage.poster.model, id: usage.poster.assetId })
      return null
    }
    const file = assets.get(referenceKey(ref.model, ref.id)), url = mediaUrl(ref)
    if (!file || !url) return null
    let poster: JsonValue = null
    if (usage.poster && names.includes('poster')) {
      const posterRef = { model: usage.poster.model, id: usage.poster.assetId }
      const posterFile = assets.get(referenceKey(posterRef.model, posterRef.id)), posterUrl = mediaUrl(posterRef)
      if (posterFile && posterUrl) poster = { id: posterFile.id, url: posterUrl, width: posterFile.width, height: posterFile.height,
        framing: (usage.poster.framing ?? null) as JsonValue }
    }
    const fields: JsonObject = {
      id: file.id, url, filename: file.filename, mimeType: file.mimeType, width: file.width, height: file.height, size: file.size, duration: file.duration,
      alt: usage.alt ?? null, caption: usage.caption ?? null, poster, framing: (usage.framing ?? null) as JsonValue,
      crop: (usage.framing?.crop ?? null) as JsonValue, focalPoint: (usage.framing?.focalPoint ?? null) as JsonValue,
    }
    return Object.fromEntries(names.map(name => [name, fields[name] ?? null]))
  }

  function richText(value: JsonValue, view: View, collecting: boolean,
    extensions: readonly NonNullable<RichTextFeatureDefinition['publicContent']>[], depth = 0, budget = { nodes: 0 }): JsonValue {
    if (!record(value) || typeof value.type !== 'string') return null
    if (depth > 64) throw new ContentError(422, 'QUERY_LIMIT', 'Rich text exceeds the projection depth limit.', { limit: 64 })
    budget.nodes++
    if (budget.nodes > CONTENT_QUERY_LIMITS.richTextNodes) throw new ContentError(422, 'QUERY_LIMIT', 'Rich text exceeds the projection node limit.', { limit: CONTENT_QUERY_LIMITS.richTextNodes })
    const type = value.type
    const attrs = record(value.attrs) ? value.attrs : {}
    if (type === 'mediaImage' || type === 'mediaVideo') {
      if (attrs.usage === undefined) return null
      const asset = publicUsage(attrs.usage, undefined, mediaFields, collecting)
      if (collecting || !record(asset)) return null
      const usage = normalizeAssetUsage(attrs.usage)
      const poster = usage.poster && record(asset.poster) ? {
        model: usage.poster.model, assetId: usage.poster.assetId,
        ...(usage.poster.framing ? { framing: usage.poster.framing as JsonValue } : {}),
      } : undefined
      return { type, attrs: { usage: { model: usage.model, assetId: usage.assetId,
        ...(usage.alt !== undefined ? { alt: usage.alt } : {}),
        ...(usage.caption !== undefined ? { caption: usage.caption } : {}),
        ...(usage.framing ? { framing: usage.framing as JsonValue } : {}),
        ...(poster ? { poster } : {}),
      }, asset } }
    }
    const nodeDeclaration = extensions.find(extension => Object.hasOwn(extension.nodes ?? {}, type))?.nodes?.[type]
    if (!docNodes.has(type) && !nodeDeclaration) return null
    const result: Record<string, JsonValue> = { type }
    if (type === 'text' && typeof value.text === 'string') result.text = value.text
    const publicAttrs = scalarAttributes(attrs, nodeDeclaration ?? [])
    if (type === 'heading') publicAttrs.level = headingLevel(attrs.level)
    if (type === 'heading' && isHeadingAnchor(attrs.anchor)) publicAttrs.anchor = attrs.anchor
    if (type === 'orderedList' && typeof attrs.start === 'number' && Number.isSafeInteger(attrs.start)) publicAttrs.start = attrs.start
    if (type === 'codeBlock' && typeof attrs.language === 'string' && /^[\w+-]{1,40}$/.test(attrs.language)) publicAttrs.language = attrs.language
    if (type === 'taskItem' && typeof attrs.checked === 'boolean') publicAttrs.checked = attrs.checked
    if (type === 'tableCell' || type === 'tableHeader') {
      for (const name of ['colspan', 'rowspan'] as const) if (typeof attrs[name] === 'number' && attrs[name] >= 1 && attrs[name] <= 100) publicAttrs[name] = attrs[name]
    }
    if (Object.keys(publicAttrs).length) result.attrs = publicAttrs
    if (Array.isArray(value.marks)) result.marks = value.marks.flatMap(mark => {
      if (!record(mark) || typeof mark.type !== 'string') return []
      if (simpleMarks.has(mark.type)) return [{ type: mark.type }] as JsonValue[]
      const markType = mark.type
      const markDeclaration = extensions.find(extension => Object.hasOwn(extension.marks ?? {}, markType))?.marks?.[markType]
      if (markDeclaration) {
        const attrs = scalarAttributes(record(mark.attrs) ? mark.attrs : {}, markDeclaration)
        return [{ type: markType, ...(Object.keys(attrs).length ? { attrs } : {}) }]
      }
      if (mark.type !== 'link' || !record(mark.attrs) || typeof mark.attrs.href !== 'string') return []
      const href = link(mark.attrs.href, view, collecting)
      return href ? [{ type: 'link', attrs: { href } }] : []
    })
    if (Array.isArray(value.content)) {
      const children = value.content.map(child => richText(child, view, collecting, extensions, depth + 1, budget)).filter(child => child !== null)
      if (!children.length && value.content.length) {
        // Keep the grid shape when visibility removes the only block in a cell.
        if (type === 'tableCell' || type === 'tableHeader') children.push({ type: 'paragraph' })
        else if (type === 'blockquote' || nodeDeclaration) return null
      }
      result.content = children
    }
    return result
  }

  async function project(value: JsonValue, plan: ContentProjection | undefined, view: View, collecting: boolean, model: CompiledModel): Promise<JsonValue> {
    if (value === null) return null
    if (!record(value)) throw new Error('Invalid projected content record')
    const output: Record<string, JsonValue> = {}
    const source: Record<string, JsonValue> = {}
    for (const item of plan?.fields ?? []) if (item.computedSourcePath) {
      const dependency = value[item.name] ?? null
      if (containsContentLimit(dependency)) throw new ContentError(422, 'QUERY_LIMIT', 'A computed field dependency exceeds its projection budget.')
      source[item.computedSourcePath] = dependency
    }
    const computedFields = (plan?.fields ?? []).flatMap(item => item.field?.type === 'computed' ? [item.field] : [])
    const computed = !collecting && computedFields.length
      ? await evaluateComputedFields({ model, ...(view.locale ? { locale: view.locale } : {}), stage: view.draft ? 'draft' : 'published' }, source, 'virtual', computedFields.map(field => field.path))
      : undefined
    for (const item of plan?.fields ?? []) {
      const field = item.field
      if (item.computedSourcePath) continue
      const entry = value[item.name] ?? null
      if (field?.type === 'computed') output[item.name] = computed ? getPath(computed, field.path) ?? null : null
      else if (item.mode === 'identity') output[item.name] = entry
      else if (item.hierarchyOperation === 'path') output[item.name] = entry
      else if (item.mode === 'relation' || item.mode === 'hierarchy' || field?.type === 'array' || field?.type === 'blocks' || field?.type === 'group') {
        if (record(entry) && entry.$contentLimit === true) throw new ContentError(422, 'QUERY_LIMIT', 'A nested field exceeds its result budget.')
        const nestedRecord = async (child: JsonValue) => {
          const type = field?.type === 'blocks' && record(child) && typeof child.type === 'string' ? child.type : undefined
          const projected = await project(child, type ? item.blocks?.[type] : item.projection, view, collecting, item.target ?? model)
          return type && record(projected) ? { type, ...projected } : projected
        }
        if (collecting && (item.mode === 'relation' || item.mode === 'hierarchy')) {
          expanded += Array.isArray(entry) ? entry.length : entry === null ? 0 : 1
          if (expanded > CONTENT_QUERY_LIMITS.relationExpansions) throw new ContentError(422, 'QUERY_LIMIT', 'Relationship expansion exceeds the request budget.', { limit: CONTENT_QUERY_LIMITS.relationExpansions })
        }
        output[item.name] = Array.isArray(entry) ? await Promise.all(entry.map(nestedRecord)) : await nestedRecord(entry)
      } else if (field?.type === 'assetUsage') output[item.name] = publicUsage(entry, field.relationTo, item.media ?? mediaFields, collecting)
      else if (field?.type === 'table') output[item.name] = projectTable(entry, field, view, collecting)
      else if (field?.type === 'richText') {
        if (record(entry) && entry.$contentLimit === true) throw new ContentError(422, 'QUERY_LIMIT', 'Rich text exceeds the field size limit.', { limit: CONTENT_QUERY_LIMITS.richTextBytes })
        const extensions = (field.richTextFeatures ?? []).flatMap(feature => richTextFeatures.get(feature) ?? [])
        const sanitized = richText(entry, view, collecting, extensions)
        if (!collecting && record(sanitized) && sanitized.type === 'doc') {
          // Derive only from the public document. Historical values remain untouched.
          const normalized = normalizeHeadingAnchors(sanitized)
          output[item.name] = item.toc ? { ...normalized, toc: extractTableOfContents(normalized).map(entry => ({ ...entry })) } : normalized
        } else {
          output[item.name] = sanitized
        }
      }
      else if (field?.type === 'link') output[item.name] = typeof entry === 'string' ? link(entry, view, collecting) : null
      else if ((field?.type === 'money' || (field?.type === 'generated' || field?.type === 'computed') && field.resultType === 'money') &&
        (entry === null || record(entry) && Object.keys(entry).every(key => key === 'amount' || key === 'currency') &&
          typeof entry.amount === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(entry.amount) && typeof entry.currency === 'string' && /^[A-Z]{3}$/.test(entry.currency))) output[item.name] = entry
      else if (entry === null || typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') output[item.name] = entry
      else throw new Error('Unsupported public content value')
    }
    return output
  }

  return {
    async collect(query: ContentQuery, value: JsonValue) { await project(value, query.projection, query, true, query.model) },
    async load(check: () => void) {
      const references = [...links.values(), ...media.values()].reduce((total, group) => total + group.ids.size, 0)
      if (references > 1000 || links.size + media.size > 64) throw new ContentError(422, 'QUERY_LIMIT', 'The public reference budget was exceeded.', { limit: 1000 })
      for (const [key, { model, view, ids }] of links) {
        check()
        visible.set(key, await session.visible(model, [...ids], view.locale, view.draft))
      }
      for (const [model, group] of media) {
        check()
        for (const asset of await session.assets(group.model, [...group.ids])) assets.set(referenceKey(model, asset.id), asset)
      }
    },
    render(query: ContentQuery, value: JsonValue): Promise<JsonValue> { return project(value, query.projection, query, false, query.model) },
  }
}

function getPath(source: Readonly<Record<string, JsonValue>>, path: string): JsonValue | undefined {
  let value: JsonValue | undefined = source
  for (const part of path.split('.')) value = record(value) ? value[part] : undefined
  return value
}

function containsContentLimit(value: JsonValue, depth = 0): boolean {
  if (depth > 64) return true
  if (Array.isArray(value)) return value.some(item => containsContentLimit(item, depth + 1))
  if (!record(value)) return false
  return value.$contentLimit === true || Object.values(value).some(item => containsContentLimit(item, depth + 1))
}

function record(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)
}

function scalarAttributes(input: JsonObject, names: readonly string[]): Record<string, JsonValue> {
  return Object.fromEntries(names.flatMap(name => {
    const value = input[name]
    return value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' ? [[name, value]] : []
  }))
}
