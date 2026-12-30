import { expect, test } from 'vite-plus/test'
import { tagOperations } from './tag-operations.js'

const selection = { model:'notes', tag:'review', documentIds:['a','b'] }
const request = { actor:'user:1', requestId:`${Date.now()}:${crypto.randomUUID()}`, selection, canRemove:true }
const result = { tags:[], total:2, assignments:{ a:['review'], b:['review'] }, changed:2 }
const operation = {
  receipt:crypto.randomUUID(), payload:selection, merge_version:'0', undone_at:null,
  instances:{ a:crypto.randomUUID(), b:crypto.randomUUID() },
}

function scripted(...responses: Record<string, unknown>[][]) {
  return tagOperations({ execute:async () => {
    const rows = responses.shift()
    if (!rows) throw new Error('Unexpected database call')
    return rows
  } }, 'test-app')
}

test('tracked receipts fail closed without an explicit application scope', async () => {
  const store = tagOperations({ execute:async () => { throw new Error('database must not be queried') } })
  await expect(store.replay(request)).rejects.toMatchObject({ code:'UNSUPPORTED_DATABASE_CAPABILITY' })
  await expect(store.save(request, result, operation.instances)).rejects.toMatchObject({ code:'UNSUPPORTED_DATABASE_CAPABILITY' })
  await expect(store.operation(request.actor, operation.receipt)).rejects.toMatchObject({ code:'UNSUPPORTED_DATABASE_CAPABILITY' })
})

test('receipt persistence rejects partial or out-of-selection instance sets before writing', async () => {
  const invalid: Record<string, string>[] = [{ a:crypto.randomUUID() }, { a:crypto.randomUUID(), c:crypto.randomUUID() }]
  for (const instances of invalid)
    await expect(scripted().save(request, result, instances)).rejects.toMatchObject({ code:'CONCURRENCY_CONFLICT' })
})

test('replay checks current remove access and suppresses expired or consumed receipts', async () => {
  const row = { ...operation, result, matches:true, active:true, expires_at:new Date() }
  expect(await scripted([], [row]).replay({ ...request, canRemove:false })).toEqual(result)
  expect(await scripted([], [{ ...row, active:false }]).replay(request)).toEqual(result)
  expect(await scripted([], [{ ...row, undone_at:new Date() }]).replay(request)).toEqual({ ...result, undone:2 })
  expect(await scripted([], [row]).replay(request)).toMatchObject({ undo:{ receipt:operation.receipt } })
})

test('reused identity with another selection and purged stale requests fail closed', async () => {
  await expect(scripted([], [{ matches:false }]).replay(request)).rejects.toMatchObject({ code:'CONCURRENCY_CONFLICT' })
  await expect(scripted([], [], []).replay(request)).rejects.toMatchObject({ code:'CONCURRENCY_CONFLICT' })
})

test('Undo stops before deletion on merge, replacement or expiry while waiting for locks', async () => {
  const tag = [{ id:selection.tag }]
  const both = [{ document_id:'a' }, { document_id:'b' }]
  for (const store of [scripted([]), scripted(tag, both.slice(1)), scripted(tag, both, [])])
    await expect(store.undo(operation)).rejects.toMatchObject({ code:'CONCURRENCY_CONFLICT' })
  expect(await scripted().undo({ ...operation, undone_at:new Date() })).toMatchObject({ changed:0, undone:2 })
})
