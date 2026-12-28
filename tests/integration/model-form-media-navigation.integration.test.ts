// @vitest-environment jsdom
import { expect, test } from 'vite-plus/test'
import { editorialField, revealEditorialField } from '../../packages/aonida/src/dashboard/models/components/editorial-navigation.js'
import { editorialItemIdentity } from '../../packages/aonida/src/dashboard/models/components/model-form.js'
import { mediaOccurrenceFieldIdentity } from '../../packages/modules/media/dashboard/media/media-usage-path.js'
import type { DashboardBootstrap } from 'aonida/contracts/dashboard'

const model = {
  fields: [{ name: 'gallery', type: 'array', localized: true,
    fields: [{ name: 'asset', type: 'assetUsage', relationTo: 'asset' }] }],
} as unknown as DashboardBootstrap['models'][number]

test('translated gallery occurrence identities keep following their row after reorder and disappear after removal', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const itemKey = (id: string) => {
    const persistedPath = mediaOccurrenceFieldIdentity(model, `gallery[${id}].asset`, 'pl')
    expect(persistedPath).toEqual(['pl', 'gallery', `@${id}`, 'asset'])
    const editorPath = editorialItemIdentity(true, 'pl', ['gallery', `@${id}`], 'asset')
    expect(editorPath).toBe(JSON.stringify(persistedPath))
    return editorPath!
  }
  const render = (ids: readonly string[]) => {
    root.replaceChildren(...ids.map(id => {
      const row = document.createElement('div')
      row.dataset.editorialItem = ''
      row.dataset.editorialField = itemKey(id)
      row.dataset.assetId = id === 'itm_target' ? 'asset-target' : 'asset-other'
      row.tabIndex = -1
      row.scrollIntoView = () => undefined
      const control = document.createElement('button')
      control.dataset.editorialControl = ''
      row.append(control)
      return row
    }))
  }

  const targetKey = itemKey('itm_target')
  render(['itm_target', 'itm_other'])
  expect(editorialField(root, targetKey)?.dataset.assetId).toBe('asset-target')

  render(['itm_other', 'itm_target'])
  const reorderedTarget = editorialField(root, targetKey)
  expect(reorderedTarget?.dataset.assetId).toBe('asset-target')
  expect(revealEditorialField(reorderedTarget!)).toBe(true)
  expect(document.activeElement).toBe(reorderedTarget?.querySelector('[data-editorial-control]'))

  render(['itm_other'])
  expect(editorialField(root, targetKey)).toBeUndefined()
  expect([...root.querySelectorAll<HTMLElement>('[data-editorial-field]')].some(item => item.dataset.assetId === 'asset-other')).toBe(true)
  root.remove()
})
