import { describe, expect, test } from 'vite-plus/test'
import { reference } from '../../aonida/src/models/declarations.js'
import { inspectReferences } from './references.js'
import type { CompiledModel } from 'aonida/models/schema'

describe('logical model references', () => {
  test('normalizes scalar and polymorphic reference targets', () => {
    expect(reference({ to: 'author' })).toEqual({ type: 'relationship', relationTo: 'author' })
    expect(reference({ to: ['article', 'page'], many: true })).toEqual({
      type: 'polymorphicRelationship', targets: ['article', 'page'], hasMany: true,
    })
  })

  test('rejects empty and duplicate targets', () => {
    expect(() => reference({ to: '' })).toThrowError(expect.objectContaining({ code: 'INVALID_FIELD' }))
    expect(() => reference({ to: ['article', 'article'] })).toThrowError(expect.objectContaining({ code: 'INVALID_FIELD' }))
  })

  test('the authoritative traversal reports strong and weak identifiers with their integrity strength', () => {
    const model = {
      id: 'articles', fields: [
        { name: 'author', path: 'author', type: 'relationship', relationTo: 'authors' },
        { name: 'illustration', path: 'illustration', type: 'relationship', relationTo: 'assets', weak: true },
      ],
    } as unknown as CompiledModel
    const result = inspectReferences(model, { author: 'usr_author_01', illustration: 'doc_asset_01' }, new Set(), new Set())
    expect(result.references).toEqual([
      { model: 'authors', id: 'usr_author_01', path: 'author', kind: 'relationship' },
      { model: 'assets', id: 'doc_asset_01', path: 'illustration', kind: 'relationship', weak: true },
    ])
  })
})
