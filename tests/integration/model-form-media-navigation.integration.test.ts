// @vitest-environment jsdom
import { expect, test } from 'vite-plus/test'
import { editorialField, mediaOccurrenceTargetMatches, nearestEditorialField, revealEditorialField, scheduleEditorialReveal } from '../../packages/aonida/src/dashboard/models/components/editorial-navigation.js'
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
    expect(mediaOccurrenceDestination(model, `gallery[${id}].asset.poster`, 'pl')).toEqual({ field: persistedPath, verifyMedia: true })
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

  const ambiguous = render([{ id: 'itm_target', assetId: 'asset-target' }, { id: 'itm_target', assetId: 'asset-target' }])
  expect(editorialField(root, targetKey)).toBeUndefined()
  expect(nearestEditorialField(root, targetKey)).toBe(ambiguous)
  root.append(ambiguous.cloneNode(true))
  expect(nearestEditorialField(root, targetKey)).toBeUndefined()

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

test('rich text links follow one localized media node and reject ambiguous or stale targets', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const schema = { fields: [{ name: 'body', type: 'richText', localized: true }] } as unknown as DashboardBootstrap['models'][number]
  const key = JSON.stringify(mediaOccurrenceDestination(schema, 'body{second}.poster', 'pl')?.field)
  const field = (locale: string) => {
    const body = document.createElement('div')
    body.dataset.editorialField = JSON.stringify([locale, 'body'])
    body.innerHTML = ['first', 'second'].map(id =>
      `<div tabindex="-1" data-editorial-control data-editorial-node="${id}" data-editorial-poster-model="asset" data-editorial-poster-id="cover"></div>`,
    ).join('')
    root.append(body)
    return body
  }
  try {
    field('en')
    const body = field('pl')
    const second = body.lastElementChild as HTMLElement
    second.scrollIntoView = () => {}
    body.prepend(second)
    const target = { model: 'asset', id: 'cover', kind: 'poster' } as const
    expect(editorialField(root, key)).toBe(second)
    expect(mediaOccurrenceTargetMatches(second, target)).toBe(true)
    expect(revealEditorialField(second)).toBe(true)
    expect(document.activeElement).toBe(second)
    second.dataset.editorialPosterId = 'replacement'
    expect(mediaOccurrenceTargetMatches(second, target)).toBe(false)
    const duplicate = second.cloneNode(true)
    body.append(duplicate)
    expect(editorialField(root, key)).toBeUndefined()
    body.removeChild(duplicate)
    second.remove()
    expect(editorialField(root, key)).toBeUndefined()
    expect(nearestEditorialField(root, key)).toBe(body)
  } finally { root.remove() }
})

test('lazy editor navigation waits for readiness and cancels superseded links', async () => {
  const root = document.createElement('div')
  const body = document.createElement('div')
  body.dataset.editorialField = JSON.stringify(['pl', 'body'])
  root.append(body)
  const key = JSON.stringify(['pl', 'body', '#media:second'])
  const calls: string[] = []
  const cancel = scheduleEditorialReveal(root, key, () => calls.push('old'))
  cancel()
  const finish = scheduleEditorialReveal(root, key, () => calls.push('new'))
  try {
    await new Promise(requestAnimationFrame)
    expect(calls).toEqual([])
    const editor = document.createElement('div')
    body.append(editor)
    editor.dataset.editorialRichTextReady = 'true'
    await Promise.resolve()
    await new Promise(requestAnimationFrame)
    expect(calls).toEqual(['new'])
  } finally { finish() }
})

test('a replaced standalone video poster cannot redirect focus to the replacement', () => {
  const schema = { fields: [{ name: 'hero', type: 'assetUsage' }] } as unknown as DashboardBootstrap['models'][number]
  const destination = mediaOccurrenceDestination(schema, 'hero.poster', null)
  expect(destination).toEqual({ field: [null, 'hero'], verifyMedia: true })
  const root = document.createElement('div')
  const field = document.createElement('div')
  field.dataset.editorialField = JSON.stringify([null, 'hero'])
  field.dataset.editorialMediaModel = 'videos'
  field.dataset.editorialMediaId = 'trailer'
  field.dataset.editorialPosterModel = 'images'
  field.dataset.editorialPosterId = 'original'
  root.append(field)
  const target = { model: 'images', id: 'original', kind: 'poster' } as const
  const key = JSON.stringify(destination?.field)
  expect(mediaOccurrenceTargetMatches(editorialField(root, key)!, target)).toBe(true)
  field.dataset.editorialPosterId = 'new'
  expect(mediaOccurrenceTargetMatches(editorialField(root, key)!, target)).toBe(false)
  expect(nearestEditorialField(root, key)).toBeUndefined()
})
