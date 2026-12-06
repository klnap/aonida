import { domOutputSpecToHTMLString } from '@tiptap/static-renderer/pm/html-string'
import { mediaRenderSpec } from './render.js'
import type { MediaResolver } from './render.js'
import { normalizeAssetUsage } from './usage.js'

export function renderMediaToHTML(kind: 'image' | 'video', usage: unknown, resolveMedia: MediaResolver): string {
  return domOutputSpecToHTMLString(mediaRenderSpec(kind, normalizeAssetUsage(usage), resolveMedia))()
}
