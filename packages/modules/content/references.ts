import type { CompiledField, CompiledModel } from "aonida/models/schema"
import { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE, normalizeAssetUsage } from '../media/usage.js'
import { isSafeRichTextUrl, parseContentLink } from './rich-text/url.js'

export interface ContentReference {
  readonly model: string
  readonly id: string
  readonly path: string
  readonly kind: 'relationship' | 'link' | 'media'
  readonly weak?: boolean
  readonly usage?: CompiledField['usage']
  readonly mediaKind?: 'visual' | 'image' | 'video'
}

export function inspectReferences(model: CompiledModel, data: unknown, uploads: ReadonlySet<string>, referenceFreeFeatures: ReadonlySet<string>) {
  const references: ContentReference[] = []
  const unsupported: string[] = []
  const invalid: string[] = []
  const link = (href: unknown, path: string) => {
    if (href === '') return
    if (typeof href !== 'string' || !isSafeRichTextUrl(href)) { invalid.push(path); return }
    const target = parseContentLink(href)
    if (target) references.push({ ...target, path, kind: uploads.has(target.model) ? 'media' : 'link' })
  }
  const usage = (value: unknown, path: string, mediaKind: ContentReference['mediaKind'], constraints?: CompiledField['usage']) => {
    const { model: assetModel, assetId, poster } = normalizeAssetUsage(value)
    if (poster && (!mediaKind || mediaKind === 'image')) throw new TypeError('Image usages cannot have a video poster.')
    references.push({ model: assetModel, id: assetId, path, kind: 'media', ...(constraints && { usage: constraints }), ...(mediaKind && { mediaKind: poster && mediaKind === 'visual' ? 'video' : mediaKind }) })
    if (poster) references.push({ model: poster.model, id: poster.assetId, path: `${path}.poster`, kind: 'media', mediaKind: 'image' })
  }
  const richText = (node: unknown, fieldPath: string, anchor = fieldPath): void => {
    if (!record(node)) return
    const attrs = record(node.attrs) ? node.attrs : {}
    const path = typeof attrs.id === 'string' ? `${fieldPath}{${attrs.id}}` : anchor
    if (node.type === MEDIA_IMAGE_NODE || node.type === MEDIA_VIDEO_NODE) {
      usage(attrs.usage, path, node.type === MEDIA_IMAGE_NODE ? 'image' : 'video')
    }
    if (Array.isArray(node.marks)) for (const mark of node.marks) {
      if (!record(mark) || mark.type !== 'link') continue
      link(record(mark.attrs) ? mark.attrs.href : undefined, path)
    }
    if (Array.isArray(node.content)) for (const child of node.content) richText(child, fieldPath, path)
  }
  const walk = (fields: readonly CompiledField[], values: unknown, parent = ''): void => {
    if (!record(values)) return
    for (const field of fields) {
      const value = values[field.name]
      if (value == null) continue
      const path = parent ? `${parent}.${field.name}` : field.name
      if (field.type === 'assetUsage') {
        const kind = field.usage?.kind ?? 'visual'
        usage(value, path, kind === 'file' || kind === 'audio' ? undefined : kind, field.usage)
      }
      else if (field.type === 'link') link(value, path)
      else if (field.type === 'relationship' && field.relationTo) {
        const media = uploads.has(field.relationTo)
        for (const id of Array.isArray(value) ? value : [value]) if (typeof id === 'string') {
          references.push({ model: field.relationTo, id, path, kind: media ? 'media' : 'relationship', ...(field.weak ? { weak: true } : {}),
            ...(media && model.upload && path === 'poster' ? { mediaKind: 'image' as const } : {}) })
        }
      } else if (field.type === 'polymorphicRelationship' && field.targets) {
        for (const ref of Array.isArray(value) ? value : [value]) {
          if (!record(ref) || typeof ref.model !== 'string' || !field.targets.includes(ref.model) || typeof ref.id !== 'string') { unsupported.push(path); continue }
          references.push({ model: ref.model, id: ref.id, path, kind: 'relationship', ...(field.weak ? { weak: true } : {}) })
        }
      } else if (field.type === 'richText') {
        if (field.richTextFeatures?.some(name => !referenceFreeFeatures.has(name))) unsupported.push(path)
        richText(value, path)
      } else if (field.type === 'group') walk(field.fields ?? [], value, path)
      else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
        for (const item of value) {
          if (!record(item)) { unsupported.push(path); continue }
          const children = field.type === 'blocks' ? field.blocks?.find(block => block.id === item.type)?.fields : field.fields
          if (!children || typeof item.id !== 'string') unsupported.push(path)
          if (children) walk(children, item, typeof item.id === 'string' ? `${path}[${item.id}]` : path)
        }
      } else if (opaqueField(field)) unsupported.push(path)
    }
  }
  walk(model.fields, data)
  return { references: [...new Map(references.map(ref => [referenceKey(ref), ref])).values()], unsupported: [...new Set(unsupported)], invalid: [...new Set(invalid)] }
}

function opaqueField(field: CompiledField): boolean {
  return field.opaqueReferences === true
}

export function mayReference(fields: readonly CompiledField[], target: string): boolean {
  return fields.some(field => field.type === 'richText' || field.type === 'link' || field.type === 'assetUsage' || field.type === 'polymorphicRelationship' && field.targets?.includes(target) || opaqueField(field) ||
    field.type === 'relationship' && field.relationTo === target ||
    mayReference(field.fields ?? [], target) || field.blocks?.some(block => mayReference(block.fields, target)))
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function referenceKey(ref: ContentReference): string {
  return JSON.stringify([ref.model, ref.id, ref.path, ref.kind, ref.mediaKind, ref.weak === true])
}

export function hasOpaqueReferences(fields: readonly CompiledField[], referenceFree: ReadonlySet<string>): boolean {
  return fields.some(field => field.richTextFeatures?.some(name => !referenceFree.has(name)) || opaqueField(field) ||
    hasOpaqueReferences(field.fields ?? [], referenceFree) || field.blocks?.some(block => hasOpaqueReferences(block.fields, referenceFree)))
}
