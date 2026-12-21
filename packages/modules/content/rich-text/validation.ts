import { getSchema } from '@tiptap/core'
import type { Extensions, JSONContent } from '@tiptap/core'
import { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Schema } from '@tiptap/pm/model'
import { normalizeHeadingAnchors } from './heading-anchors.js'
import { isSafeRichTextUrl } from './url.js'

export interface RichTextLimits {
  readonly maxBytes: number
  readonly maxNodes: number
  readonly maxDepth: number
  readonly maxTextLength: number
  readonly maxAttributeLength: number
  readonly maxTableRows: number
  readonly maxTableColumns: number
}

export const defaultRichTextLimits: RichTextLimits = Object.freeze({
  maxBytes: 1_000_000,
  maxNodes: 20_000,
  maxDepth: 64,
  maxTextLength: 750_000,
  maxAttributeLength: 4_096,
  maxTableRows: 500,
  maxTableColumns: 100,
})

export class RichTextValidationError extends Error {
  readonly code = 'INVALID_RICH_TEXT'
  constructor(message: string) { super(message); this.name = 'RichTextValidationError' }
}
const schemas = new WeakMap<object, Schema>()

/** Validates canonical ProseMirror JSON, then fills only missing stable node IDs. */
export function validateAndNormalizeRichText(value: unknown, extensions: Extensions, options: { constraints?: NonNullable<import('aonida/models/schema').CompiledField['richTextConstraints']>; complete?: boolean; normalizeIds?: boolean; normalizeAnchors?: boolean; limits?: Partial<RichTextLimits> } = {}): JSONContent {
  const limits = { ...defaultRichTextLimits, ...options.limits }
  preflightJson(value, limits)
  let encoded: string
  try { encoded = JSON.stringify(value) } catch { throw new RichTextValidationError('Rich text must be finite JSON data.') }
  if (typeof encoded !== 'string' || new TextEncoder().encode(encoded).byteLength > limits.maxBytes) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxBytes} byte limit.`)
  if (!isRecord(value) || value.type !== 'doc') throw new RichTextValidationError('Rich text root must be a ProseMirror "doc" node.')

  let schema = schemas.get(extensions)
  if (!schema) { schema = getSchema(extensions); schemas.set(extensions, schema) }
  const rules = options.constraints
  let nodeCount = 0
  let textLength = 0
  const ids = new Set<string>()
  const stack: { node: unknown; depth: number; path: string }[] = [{ node: value, depth: 0, path: 'doc' }]
  while (stack.length) {
    const current = stack.pop()!
    if (current.depth > limits.maxDepth) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxDepth} level nesting limit at ${current.path}.`)
    if (!isRecord(current.node)) throw new RichTextValidationError(`Expected a node object at ${current.path}.`)
    const node = current.node
    if (typeof node.type !== 'string') throw new RichTextValidationError(`Missing node type at ${current.path}.`)
    if (node.type !== 'doc' && rules?.allowedNodes && !rules.allowedNodes.includes(node.type))
      throw new RichTextValidationError('Node is not permitted at ' + current.path)
    if (node.type === 'heading' && rules?.headingLevels &&
        !rules.headingLevels.some(level => level === (isRecord(node.attrs) ? node.attrs.level ?? 1 : 1)))
      throw new RichTextValidationError('Heading level is not permitted at ' + current.path)
    const nodeType = schema.nodes[node.type]
    if (!nodeType) throw new RichTextValidationError(`Unknown node "${node.type}" at ${current.path}.`)
    for (const key of Object.keys(node)) if (!['type', 'attrs', 'content', 'marks', 'text'].includes(key)) throw new RichTextValidationError(`Unsupported property "${key}" at ${current.path}.`)
    nodeCount++
    if (nodeCount > limits.maxNodes) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxNodes} node limit.`)
    if (node.type === 'text') {
      if (typeof node.text !== 'string') throw new RichTextValidationError(`Text node has no string value at ${current.path}.`)
      textLength += node.text.length
      if (textLength > limits.maxTextLength) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxTextLength} character limit.`)
    } else if (node.text !== undefined) throw new RichTextValidationError(`Only text nodes may contain text at ${current.path}.`)
    validateAttributes(node.attrs, nodeType.spec.attrs ?? {}, current.path, limits.maxAttributeLength)
    const nodeId = isRecord(node.attrs) ? node.attrs.id : undefined
    if (nodeId !== undefined) {
      if (typeof nodeId !== 'string' || !nodeId || nodeId.length > 128) throw new RichTextValidationError(`Invalid stable node ID at ${current.path}.`)
      if (ids.has(nodeId)) throw new RichTextValidationError(`Duplicate rich text node ID "${nodeId}".`)
      ids.add(nodeId)
    }
    if (node.type === 'text') {
      if (node.content !== undefined) throw new RichTextValidationError(`Text nodes cannot contain child nodes at ${current.path}.`)
    } else if (node.content !== undefined && !Array.isArray(node.content)) throw new RichTextValidationError(`Node content must be an array at ${current.path}.`)
    if (Array.isArray(node.content)) node.content.forEach((child, index) => stack.push({ node: child, depth: current.depth + 1, path: `${current.path}.${node.type}[${index}]` }))
    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks)) throw new RichTextValidationError(`Node marks must be an array at ${current.path}.`)
      for (const [index, rawMark] of node.marks.entries()) {
        if (!isRecord(rawMark) || typeof rawMark.type !== 'string') throw new RichTextValidationError(`Invalid mark at ${current.path}.`)
        if (rules?.allowedMarks && !rules.allowedMarks.includes(rawMark.type))
          throw new RichTextValidationError('Mark is not permitted at ' + current.path)
        const markType = schema.marks[rawMark.type]
        if (!markType) throw new RichTextValidationError(`Unknown mark "${rawMark.type}" at ${current.path}.`)
        for (const key of Object.keys(rawMark)) if (!['type', 'attrs'].includes(key)) throw new RichTextValidationError(`Unsupported mark property "${key}" at ${current.path}.`)
        validateAttributes(rawMark.attrs, markType.spec.attrs ?? {}, `${current.path}.marks[${index}]`, limits.maxAttributeLength)
        if (rawMark.type === 'link') {
          const href = isRecord(rawMark.attrs) ? rawMark.attrs.href : undefined
          if (typeof href !== 'string' || !isSafeRichTextUrl(href)) throw new RichTextValidationError(`Unsafe or invalid link URL at ${current.path}.`)
          if (rules?.linkProtocols) {
            const protocol = /^([a-z][a-z0-9+.-]*):/i.exec(href.trim())?.[1]?.toLowerCase() ?? 'relative'
            if (!rules.linkProtocols.some(item => item === protocol)) throw new RichTextValidationError('Link protocol is not permitted at ' + current.path)
          }
          const target = isRecord(rawMark.attrs) ? rawMark.attrs.target : undefined
          if (target !== undefined && target !== null && target !== '_blank' && target !== '_self') throw new RichTextValidationError(`Unsupported link target at ${current.path}.`)
          const attrs = isRecord(rawMark.attrs) ? rawMark.attrs : {}
          if (attrs.class !== undefined && attrs.class !== null) throw new RichTextValidationError(`Custom link classes are not allowed at ${current.path}.`)
          if (attrs.rel !== undefined && attrs.rel !== null) {
            if (typeof attrs.rel !== 'string' || !/^(?:noopener|noreferrer|nofollow)(?:\s+(?:noopener|noreferrer|nofollow))*$/.test(attrs.rel)) throw new RichTextValidationError(`Unsupported link rel value at ${current.path}.`)
            if (target === '_blank' && (!attrs.rel.split(/\s+/).includes('noopener') || !attrs.rel.split(/\s+/).includes('noreferrer'))) throw new RichTextValidationError(`Links opening in a new tab must include noopener and noreferrer at ${current.path}.`)
          }
        }
      }
    }
    if (node.type === 'table' && Array.isArray(node.content)) {
      if (node.content.length > limits.maxTableRows) throw new RichTextValidationError(`Table exceeds ${limits.maxTableRows} rows at ${current.path}.`)
      const widths = node.content.map(row => isRecord(row) && Array.isArray(row.content) ? row.content.length : -1)
      if (widths.some(width => width < 0 || width > limits.maxTableColumns) || new Set(widths).size > 1) throw new RichTextValidationError(`Table rows must be rectangular and contain at most ${limits.maxTableColumns} cells at ${current.path}.`)
    }
  }

  try {
    const parsed = ProseMirrorNode.fromJSON(schema, value)
    parsed.check()
    if (rules && (rules.minLength !== undefined || rules.maxLength !== undefined || rules.minWords !== undefined || rules.maxWords !== undefined)) {
      const text = parsed.textBetween(0, parsed.content.size, '\n')
      if (text.length > (rules.maxLength ?? Infinity) || options.complete !== false && text.length < (rules.minLength ?? 0))
        throw new RichTextValidationError('Visible text length is outside the configured range.')
      if (rules.minWords !== undefined || rules.maxWords !== undefined) {
        const words = text.match(/\S+/gu)?.length ?? 0
        if (words > (rules.maxWords ?? Infinity) || options.complete !== false && words < (rules.minWords ?? 0))
          throw new RichTextValidationError('Word count is outside the configured range.')
      }
    }
  } catch (error) {
    throw new RichTextValidationError(`Invalid ProseMirror structure: ${error instanceof Error ? error.message : 'schema validation failed'}.`)
  }
  const canonical = (options.normalizeAnchors ?? options.normalizeIds) ? normalizeHeadingAnchors(value) : value
  if (canonical !== value && utf8Length(JSON.stringify(canonical)) > limits.maxBytes) {
    throw new RichTextValidationError(`Rich text exceeds the ${limits.maxBytes} byte limit after assigning heading anchors.`)
  }
  if (!options.normalizeIds) return canonical as JSONContent
  const normalized = canonical as JSONContent
  const identityTypes = new Set(extensions.find(extension => extension.name === 'uniqueID')?.options.types === 'all'
    ? Object.keys(schema.nodes).filter(type => type !== 'doc' && type !== 'text')
    : extensions.find(extension => extension.name === 'uniqueID')?.options.types ?? [])
  let assignedId = false
  const normalize = (node: JSONContent): JSONContent => {
    const nodeSchema = node.type ? schema!.nodes[node.type] : undefined
    const attrs = node.attrs ? { ...node.attrs } : {}
    if (node.type && identityTypes.has(node.type) && nodeSchema?.spec.attrs?.id && (attrs.id === undefined || attrs.id === null || attrs.id === '')) {
      attrs.id = globalThis.crypto.randomUUID()
      assignedId = true
    }
    return {
      ...node,
      ...(Object.keys(attrs).length ? { attrs } : {}),
      ...(node.content ? { content: node.content.map(normalize) } : {}),
    }
  }
  const result = normalize(normalized)
  if (assignedId && utf8Length(JSON.stringify(result)) > limits.maxBytes) {
    throw new RichTextValidationError(`Rich text exceeds the ${limits.maxBytes} byte limit after assigning node IDs.`)
  }
  return result
}

/** Reject pathological/non-JSON values before serialization or ProseMirror parsing. */
function preflightJson(value: unknown, limits: RichTextLimits): void {
  const stack: { value: unknown; depth: number; exit?: boolean }[] = [{ value, depth: 0 }]
  const ancestors = new WeakSet<object>()
  // Count a lower bound before serialization. The exact check includes JSON escapes.
  let estimatedBytes = 0
  let entries = 0
  while (stack.length) {
    const current = stack.pop()!
    if (current.exit) { ancestors.delete(current.value as object); continue }
    if (current.depth > limits.maxDepth + 8) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxDepth} level nesting limit.`)
    const item = current.value
    if (item === null || typeof item === 'boolean') { estimatedBytes += item === false ? 5 : 4; continue }
    if (typeof item === 'string') { estimatedBytes += utf8Length(item) + 2; if (estimatedBytes > limits.maxBytes) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxBytes} byte limit.`); continue }
    if (typeof item === 'number') { if (!Number.isFinite(item)) throw new RichTextValidationError('Rich text must contain only finite numbers.'); estimatedBytes += String(item).length; continue }
    if (typeof item !== 'object') throw new RichTextValidationError('Rich text must contain only JSON values.')
    if (ancestors.has(item)) throw new RichTextValidationError('Rich text must not contain cyclic references.')
    ancestors.add(item)
    stack.push({ value: item, depth: current.depth, exit: true })
    entries++
    if (entries > limits.maxNodes * 8) throw new RichTextValidationError('Rich text contains too many JSON properties.')
    if (Array.isArray(item)) {
      estimatedBytes += 2 + Math.max(0, item.length - 1)
      for (let index = item.length - 1; index >= 0; index--) stack.push({ value: item[index], depth: current.depth + 1 })
    } else {
      const prototype = Object.getPrototypeOf(item)
      if (prototype !== Object.prototype && prototype !== null) throw new RichTextValidationError('Rich text must contain plain JSON objects.')
      const keys = Object.keys(item)
      estimatedBytes += 2 + Math.max(0, keys.length - 1)
      for (const key of keys) estimatedBytes += utf8Length(key) + 3
      for (let index = keys.length - 1; index >= 0; index--) { const key = keys[index]!; stack.push({ value: (item as Record<string, unknown>)[key], depth: current.depth + 1 }) }
    }
    if (estimatedBytes > limits.maxBytes) throw new RichTextValidationError(`Rich text exceeds the ${limits.maxBytes} byte limit.`)
  }
}

function utf8Length(value: string): number {
  if (value.length > 1_000_000) throw new RichTextValidationError('Rich text contains an oversized string value.')
  return new TextEncoder().encode(value).byteLength
}

export function isRichTextRequiredValue(value: unknown): boolean {
  if (!isRecord(value) || value.type !== 'doc') return false
  const stack: unknown[] = Array.isArray(value.content) ? [...value.content] : []
  while (stack.length) {
    const current = stack.pop()
    if (!isRecord(current)) continue
    if (current.type === 'text' && typeof current.text === 'string' && current.text.trim().length > 0) return true
    if (typeof current.type === 'string' && current.type !== 'doc' && current.type !== 'paragraph' && current.type !== 'text') return true
    if (Array.isArray(current.content)) stack.push(...current.content)
  }
  return false
}

function validateAttributes(value: unknown, definitions: Record<string, unknown>, path: string, maxLength: number): void {
  if (value === undefined) return
  if (!isRecord(value)) throw new RichTextValidationError(`Attributes must be an object at ${path}.`)
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(definitions, key)) throw new RichTextValidationError(`Unsupported attribute "${key}" at ${path}.`)
    const attribute = value[key]
    if (typeof attribute === 'string' && attribute.length > maxLength) throw new RichTextValidationError(`Attribute "${key}" exceeds ${maxLength} characters at ${path}.`)
    if (!isSafeAttribute(attribute)) throw new RichTextValidationError(`Invalid attribute value "${key}" at ${path}.`)
  }
}

function isSafeAttribute(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isSafeAttribute)
  return isRecord(value) && Object.values(value).every(isSafeAttribute)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
