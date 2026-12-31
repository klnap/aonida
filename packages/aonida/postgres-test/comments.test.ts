import { createAppServices } from 'aonida/internal'
import { afterEach, describe, expect, test } from 'vite-plus/test'
import { migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { migrate, postgres } from '../src/database/postgres/index.js'

describe('PostgreSQL discussions', () => {
  test('tracks concurrent session and tab presence, updates context, and prunes expiry', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async url => {
        await migrate({ url, folder: migrations.folder })
        const runtime = await createAppServices({ models: [], database: postgres({ url, maxConnections: 2 }) })
        try {
          const store = runtime.database!.documents.comments!
          const identity = { model: 'articles', id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaa' }
          const actor = { id: 'user:editor', name: 'Editor' }
          const now = new Date()
          const later = new Date(now.getTime() + 60_000)
          const clients = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
          await store.heartbeat({ ...identity, sessionId: 'session-one', clientId: clients[0]!, actor, locale: 'en', fieldPath: ['title'], now, expiresAt: later })
          await store.heartbeat({ ...identity, sessionId: 'session-two', clientId: clients[0]!, actor: { id: 'user:other', name: 'Other' }, locale: 'fr', fieldPath: null, now, expiresAt: later })
          await store.heartbeat({ ...identity, sessionId: 'session-one', clientId: clients[1]!, actor, locale: 'de', fieldPath: null, now, expiresAt: later })
          expect(await store.presence(identity)).toHaveLength(3)
          await store.heartbeat({ ...identity, sessionId: 'session-one', clientId: clients[0]!, actor, locale: 'fr', fieldPath: ['body'], now: new Date(now.getTime() + 1_000), expiresAt: new Date(later.getTime() + 1_000) })
          expect(await store.presence(identity)).toContainEqual(expect.objectContaining({ actor, locale: 'fr', fieldPath: ['body'] }))
          await store.leave({ ...identity, actorId: 'user:other', sessionId: 'session-one', clientId: clients[0]! })
          expect(await store.presence(identity)).toHaveLength(3)
          await store.leave({ ...identity, actorId: actor.id, sessionId: 'session-one', clientId: clients[0]! })
          expect(await store.presence(identity)).toHaveLength(2)
          const past = new Date(Date.now() - 120_000)
          await store.heartbeat({ ...identity, sessionId: 'expired-session', clientId: clients[0]!, actor, locale: null, fieldPath: null, now: past, expiresAt: new Date(past.getTime() + 1_000) })
          expect(await store.prunePresence()).toBe(1)
          expect(await store.presence(identity)).toHaveLength(2)
        } finally { await runtime.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('deletes only an author-owned current comment and removes its thread with replies', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url) => {
        await migrate({ url, folder: migrations.folder })
        const runtime = await createAppServices({ models: [], database: postgres({ url, maxConnections: 2 }) })
        try {
          const subject = { model: 'articles', id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaa' }
          const threadId = crypto.randomUUID()
          const rootId = crypto.randomUUID()
          const replyId = crypto.randomUUID()
          const anchor = { scope: 'document' as const }
          await runtime.api.transaction(async (_api, tx) => {
            await tx.comments!.create({ ...subject, threadId, anchor, root: {
              id: rootId, author: { id: 'user:author', name: 'Author' }, content: [{ type: 'text', text: 'Root' }],
              createdAt: new Date().toISOString(), editedAt: null, version: 1,
            } })
            await tx.comments!.reply(threadId, {
              id: replyId, author: { id: 'user:replier', name: 'Replier' }, content: [{ type: 'text', text: 'Reply' }],
              createdAt: new Date().toISOString(), editedAt: null, version: 1,
            })
          })
          const store = runtime.database!.documents.comments!
          await expect(store.delete({ threadId, commentId: replyId, actorId: 'user:author', version: 1 })).resolves.toBe(false)
          await expect(store.delete({ threadId, commentId: replyId, actorId: 'user:replier', version: 2 })).resolves.toBe(false)
          await expect(store.delete({ threadId, commentId: replyId, actorId: 'user:replier', version: 1 })).resolves.toBe(true)
          expect(await store.get({ ...subject, threadId })).not.toBeNull()
          await expect(store.delete({ threadId, commentId: rootId, actorId: 'user:author', version: 1 })).resolves.toBe(true)
          expect(await store.get({ ...subject, threadId })).toBeNull()
          expect(await store.replies(threadId, 0, 30)).toMatchObject({ items: [], next: null })
        } finally { await runtime.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)

  test('resolves a discussion link to its exact localized field without exposing comment content', async () => {
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async url => {
        await migrate({ url, folder: migrations.folder })
        const runtime = await createAppServices({ models: [], database: postgres({ url, maxConnections: 2 }) })
        try {
          const subject = { model: 'articles', id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaa' }
          const threadId = crypto.randomUUID()
          const neighboringThreadId = crypto.randomUUID()
          const commentId = crypto.randomUUID()
          const neighboringCommentId = crypto.randomUUID()
          const now = new Date().toISOString()
          const anchor = { scope: 'localized' as const, locale: 'fr', path: ['citations', 'row_second', 'attribution'] }
          const neighboringAnchor = { scope: 'localized' as const, locale: 'en', path: ['citations', 'row_first', 'attribution'] }
          const store = runtime.database!.documents.comments!
          await runtime.api.transaction(async (_api, tx) => {
            await tx.comments!.create({ ...subject, threadId, anchor, root: {
              id: commentId, author: { id: 'user:editor', name: 'Editor' },
              content: [{ type: 'text', text: 'Confidential attribution detail' }],
              createdAt: now, editedAt: null, version: 1,
            } })
            await tx.comments!.create({ ...subject, threadId: neighboringThreadId, anchor: neighboringAnchor, root: {
              id: neighboringCommentId, author: { id: 'user:editor', name: 'Editor' },
              content: [{ type: 'text', text: 'Neighboring row detail' }],
              createdAt: now, editedAt: null, version: 1,
            } })
          })

          await expect(store.findTargets([
            { threadId, commentId },
            { threadId, commentId: neighboringCommentId },
          ])).resolves.toEqual([{ ...subject, threadId, commentId, anchor }])
          await expect(store.get({ ...subject, threadId })).resolves.toMatchObject({
            anchor,
            root: { id: commentId, content: [{ type: 'text', text: 'Confidential attribution detail' }] },
            resolvedAt: null,
          })
        } finally { await runtime.close() }
      })
    } finally { await migrations.dispose() }
  }, 180_000)
})
