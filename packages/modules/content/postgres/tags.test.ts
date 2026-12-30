import { expect, test } from 'vite-plus/test'
import { postgresTags } from './tags.js'

test('identical final assignments report different inserts and a no-op', async () => {
  const documentIds = ['a', 'b']
  const command = { action:'assign', model:'categories', documentIds, ids:['tag','tag'] } as const
  for (const addedDocumentIds of [['a'], ['b'], []]) {
    const request = { actor:'actor', requestId:'request', selection:{ model:command.model, documentIds, tag:'tag' }, canRemove:true }
    const fixture = () => {
      const rows = [
        [{ id:'tag' }],
        addedDocumentIds.map(document_id => ({ document_id, instance_id:'instance' })),
        documentIds.map(document_id => ({ document_id, tag_id:'tag' })),
        [],
        [{ receipt:'opaque', expires_at:new Date() }],
      ]
      return postgresTags({ execute:async () => rows.shift()! }, new Map(), 'test-app')
    }
    const added = addedDocumentIds.length
    const result = await fixture().assignments(command, documentIds)
    expect(result).toMatchObject({
      changed:added, added, unchanged:2 - added, assignments:{ a:['tag'], b:['tag'] },
    })
    expect(result).not.toHaveProperty('undo')
    const saved = await fixture().assignments(command, documentIds, request)
    expect(saved.changed).toBe(added)
    expect(Boolean(saved.undo)).toBe(Boolean(added))
  }
})
