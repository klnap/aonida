import { expect, test } from 'vite-plus/test'
import { extractMediaReferences } from './references.js'
import type { CompiledModel } from 'aonida/models/schema'

const source = 'doc_00000000000000000000000001'
const video = { model: 'video', assetId: 'doc_00000000000000000000000003' }
const poster = 'doc_00000000000000000000000002'

test('media reference inventory preserves each active occurrence and omits weak historical links', () => {
  const model = {
    id: 'article',
    upload: true,
    fields: [
      { name: 'hero', type: 'assetUsage', usage: { kind: 'image' } },
      {
        name: 'gallery',
        type: 'array',
        fields: [{ name: 'asset', type: 'assetUsage', usage: { kind: 'image' } }],
      },
      { name: 'body', type: 'richText' },
      { name: 'trailer', type: 'assetUsage', usage: { kind: 'video' } },
      { name: 'poster', type: 'relationship', relationTo: 'image' },
      { name: 'legacyPhoto', type: 'relationship', relationTo: 'image', weak: true },
    ],
  } as unknown as CompiledModel
  const image = (assetId: string) => ({ model: 'image', assetId })
  const inventory = extractMediaReferences(model, {
    hero: image(source),
    gallery: [
      { id: 'gallery-row-first', asset: image(source) },
      { id: 'gallery-row-second', asset: image(source) },
    ],
    body: {
      type: 'doc',
      content: [
        { type: 'mediaImage', attrs: { id: 'body-image', usage: image(source) } },
        { type: 'mediaVideo', attrs: { id: 'body-video', usage: { ...video, poster: image(poster) } } },
      ],
    },
    trailer: video,
    poster,
    legacyPhoto: source,
  }, new Set(['image', 'video']))

  expect(inventory).toEqual([
    { model: 'image', assetId: source, path: 'hero', kind: 'image' },
    { model: 'image', assetId: source, path: 'gallery[gallery-row-first].asset', kind: 'image' },
    { model: 'image', assetId: source, path: 'gallery[gallery-row-second].asset', kind: 'image' },
    { model: 'image', assetId: source, path: 'body{body-image}', kind: 'image' },
    { ...video, path: 'body{body-video}', kind: 'video' },
    { model: 'image', assetId: poster, path: 'body{body-video}.poster', kind: 'image' },
    { ...video, path: 'trailer', kind: 'video' },
    { model: 'image', assetId: poster, path: 'poster', kind: 'image' },
  ])
  expect(inventory.filter(reference => reference.assetId === source)).toHaveLength(4)
  expect(inventory.some(reference => reference.path === 'legacyPhoto')).toBe(false)
})
