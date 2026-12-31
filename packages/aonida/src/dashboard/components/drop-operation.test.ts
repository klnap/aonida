import { expect, test, vi } from 'vite-plus/test'
import { beginDrop, targetKey, type DropSource, type DropTarget } from './drop-operation.js'

function fixture() {
  const commit = vi.fn<DropSource['commit']>()
  const source: DropSource = {
    items: ['a', 'b'].map(id => ({ kind: 'record', id, body: 'private' })),
    label: 'Selected records', intents: ['assign'], commit,
  }
  const target: DropTarget = {
    identity: { kind: 'folder', id: 'photos' }, label: 'Photos', intent: 'assign', accepts: () => true,
  }
  return { source, target, commit, key: targetKey(target) }
}

test('rechecks selection, target and permissions before the owner can mutate anything', async () => {
  const { source, target, commit, key } = fixture()
  const operation = beginDrop(source)!
  expect(operation.evaluate(source, target)?.decision).toBe(true)
  await operation.finish({ ...source, items: source.items.slice(1) }, target, key)
  await operation.finish(source, { ...target, identity: { kind: 'folder', id: 'other' } }, key)
  await operation.finish(source, { ...target, accepts: () => 'Read only' }, key)
  await operation.finish({ ...source, intents: [] }, target, key)
  operation.cancel()
  await operation.finish(source, target, key)
  expect(commit).not.toHaveBeenCalled()
})

test('a resource assignment gesture cannot invoke a tag hierarchy move', async () => {
  const commit = vi.fn<DropSource['commit']>()
  const source: DropSource = {
    items: [{ kind: 'managed', id: 'resource-1' }],
    label: 'Selected resource',
    intents: ['assign'],
    commit,
  }
  const target: DropTarget = {
    identity: { kind: 'tag-parent', id: 'destination' },
    label: 'Exhibitions / 2027',
    intent: 'reparent',
    accepts: request => request.items.every(item => item.kind === 'tag') ? true : 'Only tags can move here',
  }
  const operation = beginDrop(source)!

  expect(operation.evaluate(source, target)).toBeUndefined()
  await operation.finish(source, target, targetKey(target))
  expect(commit).not.toHaveBeenCalled()
})

test('only identities reach a single pending commit and cancellation suppresses success', async () => {
  const { source, target, commit, key } = fixture()
  const operation = beginDrop(source)!
  const first = operation.finish(source, target, key)
  const duplicate = operation.finish(source, target, key)
  operation.cancel()
  expect(await first).toBe(false)
  expect(await duplicate).toBeUndefined()
  expect(commit).toHaveBeenCalledTimes(1)
  expect(commit.mock.calls[0]![0]).toEqual({
    items: [{ kind: 'record', id: 'a' }, { kind: 'record', id: 'b' }],
    target: target.identity, intent: 'assign',
  })
  expect(commit.mock.calls[0]![1].aborted).toBe(true)
})

test('owner failures propagate and a failed gesture cannot replay', async () => {
  const { source, target, commit, key } = fixture()
  commit.mockRejectedValueOnce(new Error('Conflict'))
  const operation = beginDrop(source)!
  await expect(operation.finish(source, target, key)).rejects.toThrow('Conflict')
  expect(await operation.finish(source, target, key)).toBeUndefined()
  expect(commit).toHaveBeenCalledTimes(1)
})

test('a revised source cannot complete an already picked-up move', async () => {
  const { source, target, key, commit } = fixture()
  const operation = beginDrop({ ...source, revision: 'original' })!
  const refreshed = { ...source, revision: 'changed-by-another-editor' }
  expect(operation.evaluate(refreshed, target)).toBeUndefined()
  await operation.finish(refreshed, target, key)
  expect(commit).not.toHaveBeenCalled()
})
