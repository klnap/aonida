import type { CompiledField } from '@aonida/modules/browser'
import type { LogicalDataType, RichTextFeatureDefinition } from '@aonida/modules/browser'
import type { DashboardField } from 'aonida/contracts/dashboard'
import type { en } from '../../i18n/translations/en.js'
import { isRecord } from '../../components/dashboard-format.js'

const clipboardPrefix = 'TBD-CMS clipboard v1\n'
const limit = 512_000

export class EditorialClipboardError extends Error {
  constructor(readonly reason: keyof typeof en.editor.document.clipboard) {
    super(reason)
  }
}
export type ClipboardOptions = {
  features: readonly RichTextFeatureDefinition[]
  loadFeatures?: (() => Promise<readonly RichTextFeatureDefinition[]>) | undefined
  append?: boolean
}

export async function copyEditorialValue(field: DashboardField, value: unknown, locale?: string): Promise<void> {
  if (field.sensitive) throw new EditorialClipboardError("incompatibleContent")
  const payload = JSON.stringify({ type: field.type, dataType: field.dataType, relationTo: field.relationTo,
    localized: field.localized, locale: field.localized ? locale : undefined, value })
  if (payload.length > limit) throw new EditorialClipboardError('copyTooLarge')
  await navigator.clipboard.writeText(clipboardPrefix + payload)
}

function parseClipboardJson(text: string): unknown {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new EditorialClipboardError('invalidJson') }
  const pending = [{ value, depth: 0 }]
  while (pending.length) {
    const item = pending.pop()!
    if (item.depth > 64) throw new EditorialClipboardError('tooDeep')
    if (Array.isArray(item.value)) {
      for (const child of item.value) pending.push({ value: child, depth: item.depth + 1 })
    } else if (isRecord(item.value)) {
      for (const [key, child] of Object.entries(item.value)) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') throw new EditorialClipboardError('unsupportedKey')
        pending.push({ value: child, depth: item.depth + 1 })
      }
    }
  }
  return value
}

function compile(field: DashboardField): CompiledField {
  const { fields, blocks, columns, ...base } = field
  return { ...base, dataType: field.dataType as LogicalDataType, trackChanges: field.trackChanges !== false,
    unique: field.unique === true,
    ...(fields ? { fields: fields.map(compile) } : {}),
    ...(blocks ? { blocks: blocks.map(block => ({ ...block, fields: block.fields.map(compile) })) } : {}),
    ...(columns ? { columns: columns.map(compile) } : {}) }
}

function withoutIdentities(field: DashboardField, value: unknown, duplicate: boolean): unknown {
  if (value === null) return value
  const project = (fields: readonly DashboardField[], input: Record<string, unknown>, reserved: readonly string[] = []) => {
    for (const key of Object.keys(input)) {
      if (!reserved.includes(key) && !fields.some(child => child.name === key)) throw new EditorialClipboardError('unsupportedStructure')
    }
    return Object.fromEntries(fields.flatMap(child => Object.hasOwn(input, child.name) && !(duplicate && child.unique)
      ? [[child.name, withoutIdentities(child, input[child.name], duplicate)]] : []))
  }
  if (field.type === 'group' && isRecord(value)) return project(field.fields ?? [], value)
  if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) return value.map(item => {
    if (!isRecord(item)) throw new EditorialClipboardError('invalidItem')
    if (field.type === 'array') return project(field.fields ?? [], item, ['id'])
    const block = field.blocks?.find(block => block.id === item.type)
    if (!block) throw new EditorialClipboardError('missingBlock')
    return { type: block.id, ...project(block.fields, item, ['id', 'type']) }
  })
  if (field.type === 'richText') {
    const stripNodeIds = (node: unknown): unknown => {
      if (!isRecord(node)) return node
      const { id: _id, ...attrs } = isRecord(node.attrs) ? node.attrs : {}
      const { attrs: _attrs, content, ...rest } = node
      return { ...rest, ...(Object.keys(attrs).length ? { attrs } : {}), ...(Array.isArray(content) ? { content: content.map(stripNodeIds) } : content !== undefined ? { content } : {}) }
    }
    return stripNodeIds(value)
  }
  return value
}

async function validateEditorialValue(field: DashboardField, value: unknown, options: ClipboardOptions, duplicate: boolean): Promise<unknown> {
  const { splitAndValidateDocument, RichTextFeatureRegistry } = await import('@aonida/modules/browser')
  const needsRichText = (definition: DashboardField): boolean => definition.type === 'richText' ||
    Boolean(definition.fields?.some(needsRichText) || definition.blocks?.some(block => block.fields.some(needsRichText)))
  const supplied = options.loadFeatures && needsRichText(field) ? [...options.features, ...await options.loadFeatures()] : options.features
  const features = [...new Map(supplied.map(feature => [feature.name, feature])).values()]
  const richText = RichTextFeatureRegistry.fromFeatures(features)
  const schema = compile(field)
  const target = options.append ? { ...schema, minRows: 0 } : schema
  const { document, locale } = splitAndValidateDocument([target], { [target.name]: withoutIdentities(field, value, duplicate) }, {
    complete: false, defaults: false, richText,
  })
  const shared = document[target.name]
  const localized = locale[target.name]
  if (shared !== undefined && localized !== undefined) throw new EditorialClipboardError('splitScopes')
  return shared ?? localized ?? null
}

export function prepareEditorialValue(field: DashboardField, value: unknown, options: ClipboardOptions): Promise<unknown> {
  return validateEditorialValue(field, value, options, false)
}

export async function duplicateDocumentValues(fields: readonly DashboardField[], source: Readonly<Record<string, unknown>>, options: ClipboardOptions): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.sensitive || field.unique || !Object.hasOwn(source, field.name)) continue
    result[field.name] = await validateEditorialValue(field, source[field.name], options, true)
  }
  return result
}

export async function pasteEditorialValue(field: DashboardField, locale: string | undefined, options: ClipboardOptions): Promise<unknown> {
  const input = await navigator.clipboard.readText()
  if (input.length > limit) throw new EditorialClipboardError('pasteTooLarge')
  if (!input.startsWith(clipboardPrefix)) {
    if (['text', 'textarea', 'identifier'].includes(field.type)) return validateEditorialValue(field, input, options, false)
    if (field.type === 'json') return validateEditorialValue(field, parseClipboardJson(input), options, false)
    throw new EditorialClipboardError('incompatibleContent')
  }
  const payload = parseClipboardJson(input.slice(clipboardPrefix.length))
  if (!isRecord(payload) || payload.type !== field.type || payload.dataType !== field.dataType ||
      payload.relationTo !== field.relationTo || payload.localized !== field.localized ||
      (field.localized && payload.locale !== locale) || !Object.hasOwn(payload, 'value')) {
    throw new EditorialClipboardError('scopeMismatch')
  }
  return validateEditorialValue(field, payload.value, options, false)
}

export function duplicateEditorialItems(field: DashboardField, items: unknown[], options: ClipboardOptions): Promise<unknown[]> {
  return validateEditorialValue(field, items, { ...options, append: true }, true).then(value => {
    if (!Array.isArray(value)) throw new EditorialClipboardError('invalidDuplicate')
    return value
  })
}
