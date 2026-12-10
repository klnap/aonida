import { Node } from '@tiptap/core'
import type { RichTextFeatureDefinition } from '../../../../runtime/src/types.js'
import { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE, normalizeAssetUsage } from '../../media/usage.js'
import { mediaRenderSpec } from '../../media/render.js'
import type { MediaResolver } from '../../media/render.js'

export function mediaRichTextFeature(resolveMedia?: MediaResolver): RichTextFeatureDefinition {
  return { name: 'media', extensions: [mediaNode('image', resolveMedia), mediaNode('video', resolveMedia)] }
}

function mediaNode(kind: 'image' | 'video', resolveMedia?: MediaResolver) {
  return Node.create({
    name: kind === 'image' ? MEDIA_IMAGE_NODE : MEDIA_VIDEO_NODE,
    group: 'block',
    atom: true,
    draggable: true,
    addAttributes() {
      return {
        usage: {
          default: null,
          rendered: false,
          validate(value: unknown) {
            const usage = normalizeAssetUsage(value)
            if (kind === 'image' && usage.poster) throw new TypeError('An image cannot have a video poster.')
          },
        },
      }
    },
    renderHTML({ node }) { return mediaRenderSpec(kind, normalizeAssetUsage(node.attrs.usage), resolveMedia) },
  })
}
