import { expect, test, vi } from 'vite-plus/test'
import type { CompiledModel } from 'aonida/models/schema'
import type { LocalDocument } from '../types.js'
import { expandPreview, previewAccess } from './perspective.js'

const model = { fields: [{ type: 'relationship', name: 'links', relationTo: 'cards' }] } as unknown as CompiledModel
const page = () => ({ id: 'page', links: ['same', 'same'] } as unknown as LocalDocument)

test('each projected edge costs budget even when one query resolves duplicate IDs', async () => {
  const read = vi.fn(async () => [])
  const budget = { remaining: 3 }
  const first = page()
  await expandPreview(model, [first], 2, budget, read)
  expect(first.links).toEqual([null, null])
  expect(read).toHaveBeenCalledWith('cards', ['same'], 1)
  await expect(expandPreview(model, [page()], 1, budget, read)).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
  expect(read).toHaveBeenCalledTimes(1)
})

test('polymorphic relationships cannot bypass preview checks inside groups', () => {
  const unsafe = { ...model, fields: [{ type: 'group', fields: [{ type: 'polymorphicRelationship' }] }] } as unknown as CompiledModel
  expect(() => previewAccess(unsafe, [unsafe], {
    actor: { type: 'user', id: 'editor' },
    authorization: { superAdmin: true, roles: [], permissions: [] },
  })).toThrow(expect.objectContaining({ code: 'RECORD_ACCESS_DENIED' }))
})
