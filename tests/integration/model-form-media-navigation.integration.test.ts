// @vitest-environment jsdom
import { expect, test } from 'vite-plus/test'
import { editorialField, mediaOccurrenceTargetMatches, nearestEditorialField, revealEditorialField } from '../../packages/aonida/src/dashboard/models/components/editorial-navigation.js'
import { editorialItemIdentity } from '../../packages/aonida/src/dashboard/models/components/model-form.js'
import { mediaOccurrenceDestination } from '../../packages/modules/media/dashboard/media/media-usage-path.js'
import type { DashboardBootstrap } from 'aonida/contracts/dashboard'

const model = {
  fields: [{ name: 'gallery', type: 'array', localized: true,
    fields: [{ name: 'asset', type: 'assetUsage', relationTo: 'asset' }] }],
} as unknown as DashboardBootstrap['models'][number]

test('translated gallery links follow the same asset after reorder and fall back safely after replacement or removal', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const itemKey = (id: string) => {
    const persistedPath = mediaOccurrenceDestination(model, `gallery[${id}].asset`, 'pl')?.field
    expect(persistedPath).toEqual(['pl', 'gallery', `@${id}`, 'asset'])
    expect(mediaOccurrenceDestination(model, `gallery[${id}].asset.poster`, 'pl')).toEqual({ field: persistedPath, gallery: true })
    const editorPath = editorialItemIdentity(true, 'pl', ['gallery', `@${id}`], 'asset')
    expect(editorPath).toBe(JSON.stringify(persistedPath))
    return editorPath!
  }
  const render = (rows: readonly { id: string; assetId: string; posterId?: string }[]) => {
    const gallery = document.createElement('div')
    gallery.dataset.editorialField = JSON.stringify(['pl', 'gallery'])
    gallery.tabIndex = -1
    gallery.scrollIntoView = () => undefined
    gallery.append(...rows.map(({ id, assetId, posterId }) => {
      const row = document.createElement('div')
      row.dataset.editorialItem = ''
      row.dataset.editorialField = itemKey(id)
      row.dataset.editorialMediaModel = 'asset'
      row.dataset.editorialMediaId = assetId
      if (posterId) {
        row.dataset.editorialPosterModel = 'asset'
        row.dataset.editorialPosterId = posterId
      }
      row.tabIndex = -1
      row.scrollIntoView = () => undefined
      const control = document.createElement('button')
      control.dataset.editorialControl = ''
      row.append(control)
      return row
    }))
    root.replaceChildren(gallery)
    return gallery
  }

  const targetKey = itemKey('itm_target')
  render([{ id: 'itm_target', assetId: 'asset-target', posterId: 'poster-target' }, { id: 'itm_other', assetId: 'asset-other' }])
  const initialTarget = editorialField(root, targetKey)
  expect(mediaOccurrenceTargetMatches(initialTarget!, { model: 'asset', id: 'asset-target', kind: 'asset' })).toBe(true)
  expect(mediaOccurrenceTargetMatches(initialTarget!, { model: 'asset', id: 'poster-target', kind: 'poster' })).toBe(true)

  render([{ id: 'itm_other', assetId: 'asset-other' }, { id: 'itm_target', assetId: 'asset-target', posterId: 'poster-target' }])
  const reorderedTarget = editorialField(root, targetKey)
  expect(mediaOccurrenceTargetMatches(reorderedTarget!, { model: 'asset', id: 'asset-target', kind: 'asset' })).toBe(true)
  expect(revealEditorialField(reorderedTarget!)).toBe(true)
  expect(document.activeElement).toBe(reorderedTarget?.querySelector('[data-editorial-control]'))

  const replacementParent = render([{ id: 'itm_target', assetId: 'asset-replaced' }, { id: 'itm_other', assetId: 'asset-other' }])
  const replacedTarget = editorialField(root, targetKey)
  expect(replacedTarget).toBeTruthy()
  expect(mediaOccurrenceTargetMatches(replacedTarget!, { model: 'asset', id: 'asset-target', kind: 'asset' })).toBe(false)
  const replacementFallback = nearestEditorialField(root, targetKey)
  expect(replacementFallback).toBe(replacementParent)
  const focused: EventTarget[] = []
  replacementParent.addEventListener('focusin', event => { if (event.target) focused.push(event.target) })
  expect(revealEditorialField(replacementFallback!, 'center', 'container')).toBe(true)
  expect(focused).toEqual([replacementParent])
  expect(document.activeElement).toBe(replacementParent)

  const deletedParent = render([{ id: 'itm_other', assetId: 'asset-other' }])
  expect(editorialField(root, targetKey)).toBeUndefined()
  const deletedFallback = nearestEditorialField(root, targetKey)
  expect(deletedFallback).toBe(deletedParent)
  expect(revealEditorialField(deletedFallback!, 'center', 'container')).toBe(true)
  expect(document.activeElement).toBe(deletedParent)
  root.remove()
})
