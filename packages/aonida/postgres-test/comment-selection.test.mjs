import { Model, array, richText, text } from '../src/models/declarations.js'
import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const selectionStory = Model({
  name: 'selectionStory',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text({ required: true, localized: true }),
    body: richText({ required: false, localized: true }),
    sections: array({ required: false, localized: true, fields: {
      body: richText({ required: false, localized: true }),
    } }),
  },
})

test('a nested field thread stays with its verified row and hides when that row is removed', () =>
  scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const phrase = 'A duplicate phrase from 1923.'
    const richText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: phrase }] }] }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Selection fixture', sections: [{ body: richText }, { body: richText }],
    } })
    const [first, selected] = document.sections
    expect(first.id).not.toBe(selected.id)
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + selected.id, 'body'] }
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Discuss the second occurrence.' }],
    }, 'pl')
    const thread = async () => (await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    expect(await thread()).toMatchObject({ anchor, unavailable: false })

    const reordered = await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: document.version,
      data: { sections: [...document.sections].reverse() },
    })
    expect(await thread()).toMatchObject({ anchor, unavailable: false })
    const moved = (await client.getDocument('selectionStory', document.id, 'pl')).document
    expect(moved.sections.map(row => row.id)).toEqual([selected.id, first.id])
    expect(moved.sections[0].body.content[0].content[0].text).toBe(phrase)

    await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: reordered.document.version,
      data: { sections: moved.sections.filter(row => row.id !== selected.id) },
    })
    const unavailable = await thread()
    expect(unavailable).toMatchObject({ anchor, unavailable: true })
    expect(JSON.stringify(unavailable)).not.toContain(phrase)
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name },
    allows: () => true,
    mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('a nested selection detaches on ambiguous copy and stays detached after revision restore', () =>
  scenario(async ({ dashboard, services }) => {
    const client = await dashboard()
    const phrase = 'A duplicate phrase from 1923.'
    const richText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: phrase }] }] }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Selection fixture', sections: [{ body: richText }, { body: richText }],
    } })
    const original = document.sections
    const selected = original[1]
    const current = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const block = current.sections.find(row => row.id === selected.id).body.content[0]
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + selected.id, 'body'], selection: {
      version: 1, sourceVersion: current.version, sourceUpdatedAt: current.updatedAt,
      start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: phrase.length },
      quote: phrase, before: '', after: '',
    } }
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Discuss the second occurrence.' }],
    }, 'pl')
    const thread = async () => (await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    const revisions = await services.api.findRevisions({ model: 'selectionStory', id: document.id, locale: 'pl' })
    const initialRevision = revisions.results.find(revision => revision.version === current.version && revision.locale === 'pl')
    expect(initialRevision).toBeTruthy()

    const mappingKey = JSON.stringify(['localized', 'pl', anchor.path])
    const reordered = await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: current.version,
      data: { sections: [...original].reverse() },
      selectionMappingKeys: [mappingKey],
      selectionMappings: [{ key: mappingKey, threadId, selection: {
        start: anchor.selection.start, end: anchor.selection.end,
        quote: phrase, before: '', after: '',
      } }],
    })
    const afterReorder = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const reorderedThread = await thread()
    expect(afterReorder.sections.map(row => row.id)).toEqual([selected.id, original[0].id])
    expect(reorderedThread.anchor.selection).toMatchObject({
      sourceVersion: reordered.document.version,
      sourceUpdatedAt: reordered.document.updatedAt,
      start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: phrase.length }, quote: phrase,
    })
    expect(reorderedThread.detached).not.toBe(true)

    const copied = await services.api.update({ model: 'selectionStory', id: document.id, locale: 'pl',
      expectedVersion: afterReorder.version,
      data: { sections: [afterReorder.sections[0], { body: richText }, afterReorder.sections[1]] },
    })
    const copiedRows = (await client.getDocument('selectionStory', document.id, 'pl')).document.sections
    expect(copiedRows).toHaveLength(3)
    expect(copiedRows[0].id).toBe(selected.id)
    expect(copiedRows[1].id).not.toBe(selected.id)
    expect(copiedRows[2].id).toBe(original[0].id)
    const detachedAfterCopy = await thread()
    expect(detachedAfterCopy).toMatchObject({ detached: true, originalQuote: phrase, anchor: { scope: 'localized', path: anchor.path } })
    expect(detachedAfterCopy.anchor).not.toHaveProperty('selection')

    const moved = await services.api.update({ model: 'selectionStory', id: document.id, locale: 'pl',
      expectedVersion: copied.version, data: { sections: [...copiedRows].reverse() },
    })
    expect(await thread()).toMatchObject({ detached: true, originalQuote: phrase })
    const removed = await services.api.update({ model: 'selectionStory', id: document.id, locale: 'pl',
      expectedVersion: moved.version,
      data: { sections: copiedRows.slice(1).reverse() },
    })
    expect(await thread()).toMatchObject({ detached: true, originalQuote: phrase })
    const restored = await client.restoreRevision('selectionStory', document.id, initialRevision.id, {
      locale: 'pl', expectedVersion: removed.version,
    })
    expect(restored.document.sections.map(row => row.id)).toEqual([original[0].id, selected.id])
    expect((await thread())).toMatchObject({ detached: true, originalQuote: phrase })
    expect((await thread()).anchor).not.toHaveProperty('selection')
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('selection mentions disappear from the inbox when the recipient loses document access', () => {
  let recipientId
  return scenario(async ({ dashboard, services, owner, authentication, password, login }) => {
    const client = await dashboard()
    const access = services.accessManagement
    const email = 'selection-reviewer@example.test'
    const role = await access.createRole({ name: 'Selection reviewer', actorId: owner.id,
      permissions: ['documents:read', 'model.selectionstory:read', 'field.selectionstory.body:read'] })
    const invite = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 1, actorId: owner.id })
    const names = { firstName: 'Selection', lastName: 'Reviewer' }
    recipientId = await authentication.establishInvitedAccount({ ...names, email, password })
    await access.acceptInvitation({ ...names, token: invite.token, userId: recipientId })
    const reviewer = await login(email)
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Selection notification', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Private selected excerpt.' }] }] },
    } })
    const current = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const block = current.body.content[0]
    const quote = 'Private selected excerpt.'
    const anchor = { scope: 'localized', locale: 'pl', path: ['body'], selection: {
      version: 1, sourceVersion: current.version, sourceUpdatedAt: current.updatedAt,
      start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: quote.length },
      quote, before: '', after: '',
    } }
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'mention', id: 'user:' + recipientId }],
    }, 'pl')
    const inbox = () => reviewer('/api/admin/notifications?type=comment.mentioned')
    const visible = await inbox()
    expect(visible).toMatchObject({ unreadCount: 1, items: [{ resource: {
      kind: 'document.comment', model: 'selectionStory', id: document.id, threadId,
      anchor: { scope: 'localized', locale: 'pl', path: ['body'] },
    } }] })
    expect(JSON.stringify(visible)).not.toContain(quote)
    await access.assignRoles({ actorId: owner.id, userId: recipientId, roleIds: [] })
    expect(await inbox()).toMatchObject({ unreadCount: 0, items: [] })
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true,
    mentionable: async () => recipientId ? [{ id: 'user:' + recipientId, name: 'Selection Reviewer' }] : [],
  }), undefined, { models: [selectionStory] })
})

test('a range is checked against the exact saved Rich Text block and source version', () => {
  let denied
  return scenario(async ({ dashboard, sql }) => {
    const client = await dashboard()
    const phrase = 'A duplicate phrase from 1923.'
    const source = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'Before ' }, { type: 'text', text: phrase, marks: [{ type: 'bold' }] },
      { type: 'text', text: ' after' },
    ] }] }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Selection fixture', sections: [{ body: source }, { body: source }],
    } })
    const selected = document.sections[1]
    const current = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const field = current.sections.find(row => row.id === selected.id).body
    const block = field.content[0]
    const text = block.content.map(node => node.text ?? '').join('')
    const offset = text.indexOf(phrase)
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + selected.id, 'body'], selection: {
      version: 1, sourceVersion: current.version, sourceUpdatedAt: current.updatedAt,
      start: { blockId: block.attrs.id, offset }, end: { blockId: block.attrs.id, offset: offset + phrase.length },
      quote: phrase, before: 'Before ', after: ' after',
    } }
    const created = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Review this occurrence.' }],
    }, 'pl')
    const thread = (await client.commentThread('selectionStory', document.id, 'draft', created.threadId, undefined, 'pl')).thread
    expect(thread.anchor.selection).toEqual(anchor.selection)
    expect(thread.anchor.path).toEqual(anchor.path)
    const highlights = () => client.commentHighlights('selectionStory', document.id, 'draft', undefined, 'pl')
    expect(await highlights()).toEqual([{
      threadId: created.threadId,
      anchor: { scope: 'localized', locale: 'pl', path: anchor.path },
      range: { sourceVersion: current.version, sourceUpdatedAt: current.updatedAt,
        start: anchor.selection.start, end: anchor.selection.end, quote: phrase },
    }])

    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, selection: { ...anchor.selection, quote: 'forged' } },
      content: [{ type: 'text', text: 'This must not be stored.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, selection: { ...anchor.selection, start: { ...anchor.selection.start, offset: offset + phrase.length } } },
      content: [{ type: 'text', text: 'This range is inverted.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })

    for (const scope of ['localized', 'document']) {
      denied = scope
      if (scope === 'localized') expect(await highlights()).toEqual([])
      else await expect(highlights()).rejects.toMatchObject({ code: 'COMMENT_ACCESS_DENIED' })
      await expect(client.commentThread('selectionStory', document.id, 'draft', created.threadId, undefined, 'pl'))
        .rejects.toMatchObject({ code: 'COMMENT_ACCESS_DENIED' })
      await expect(client.changeComment('selectionStory', document.id, 'draft', {
        action: 'create', anchor, content: [{ type: 'text', text: 'Denied.' }],
      }, 'pl')).rejects.toMatchObject({ code: 'COMMENT_ACCESS_DENIED' })
    }
    denied = undefined
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, locale: 'removed' }, content: [{ type: 'text', text: 'Missing locale.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await sql`SELECT id FROM public.editorial_comment_threads WHERE document_id=${document.id}`).toEqual([{ id: created.threadId }])
    denied = 'localized'
    const edited = await client.updateDocument('selectionStory', document.id, { locale: 'pl', scope: 'localized',
      expectedVersion: current.version,
      selectionMappings: [{ key: JSON.stringify(['localized', 'pl', anchor.path]), threadId: created.threadId, selection: {
        start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: 7 }, quote: 'Changed', before: '', after: ' source.',
      } }],
      data: { sections: document.sections.map(row => ({ ...row,
        body: row.id === selected.id ? { ...source, content: [{ type: 'paragraph', attrs: { id: block.attrs.id }, content: [{ type: 'text', text: 'Changed source.' }] }] } : row.body,
      })) } })
    expect(edited.document.version).toBe(current.version + 1)
    expect(await highlights()).toEqual([])
    denied = undefined
    const refreshedThread = (await client.commentThread('selectionStory', document.id, 'draft', created.threadId, undefined, 'pl')).thread
    expect(refreshedThread).toMatchObject({ unavailable: true, anchor: { path: anchor.path } })
    expect(refreshedThread.anchor.selection).toBeUndefined()
    const stale = { ...anchor, selection: { ...anchor.selection, sourceVersion: edited.document.version } }
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: stale, content: [{ type: 'text', text: 'Stale selection must fail.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })

    const changed = await client.getDocument('selectionStory', document.id, 'pl')
    const changedText = 'Changed source.'
    const changedSelection = { ...anchor, selection: { ...anchor.selection,
      sourceVersion: changed.document.version, sourceUpdatedAt: changed.document.updatedAt,
      start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: changedText.length },
      quote: changedText, before: '', after: '',
    } }
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'reattach', threadId: created.threadId, version: refreshedThread.version - 1, anchor: changedSelection,
    }, 'pl')).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    const reattached = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'reattach', threadId: created.threadId, version: refreshedThread.version, anchor: changedSelection,
    }, 'pl')
    expect(reattached).toMatchObject({ ok: true })
    const restoredThread = (await client.commentThread('selectionStory', document.id, 'draft', created.threadId, undefined, 'pl')).thread
    expect(restoredThread).toMatchObject({ id: created.threadId, anchor: changedSelection, unavailable: false,
      root: { content: [{ type: 'text', text: 'Review this occurrence.' }] } })
    const [persisted] = await sql`SELECT anchor FROM public.editorial_comment_threads WHERE id=${created.threadId}`
    expect(persisted.anchor.originalSelection).toEqual(anchor.selection)
    expect(restoredThread.anchor).not.toHaveProperty('originalSelection')
    await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: changed.document.version,
      data: { sections: changed.document.sections.map(row => ({ ...row,
        body: row.id === selected.id ? { ...source, content: [{ type: 'paragraph',
          attrs: { id: block.attrs.id }, content: [{ type: 'text', text: 'Changed again.' }],
        }] } : row.body,
      })) },
    })
    const afterReattach = (await client.commentThread('selectionStory', document.id, 'draft', created.threadId, undefined, 'pl')).thread
    expect(afterReattach).toMatchObject({ unavailable: true, anchor: { scope: anchor.scope, path: anchor.path } })
    expect(afterReattach.anchor).not.toHaveProperty('selection')
    expect(afterReattach.anchor).not.toHaveProperty('originalSelection')
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: (_subject, _action, anchor) => anchor.scope !== denied, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
})

test('selection offsets follow saved Unicode text across formatting nodes and reject unsupported boundaries', () =>
  scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const prefix = 'Intro '
    const selectionText = '😀cafe\u0301'
    const suffix = ' ends.'
    const source = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: prefix },
      { type: 'text', text: '😀', marks: [{ type: 'bold' }] },
      { type: 'text', text: 'cafe\u0301', marks: [{ type: 'italic' }] },
      { type: 'hardBreak' },
      { type: 'text', text: suffix },
    ] }, { type: 'paragraph', content: [{ type: 'text', text: 'Second paragraph.' }] }] }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Unicode selection', sections: [{ body: source }],
    } })
    const row = document.sections[0]
    const saved = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const block = saved.sections.find(item => item.id === row.id).body.content[0]
    const rendered = prefix + selectionText
    const start = rendered.indexOf(selectionText)
    const base = { version: 1, sourceVersion: saved.version, sourceUpdatedAt: saved.updatedAt,
      start: { blockId: block.attrs.id, offset: start },
      end: { blockId: block.attrs.id, offset: start + selectionText.length },
      quote: selectionText, before: prefix, after: '\n' + suffix }
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + row.id, 'body'], selection: base }
    const created = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Unicode is preserved.' }],
    }, 'pl')
    expect((await client.commentThread('selectionStory', document.id, 'draft', created.threadId, undefined, 'pl')).thread.anchor.selection).toEqual(base)

    const second = saved.sections.find(item => item.id === row.id).body.content[1]
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, selection: { ...base,
        start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: second.attrs.id, offset: 1 },
      } }, content: [{ type: 'text', text: 'Cross paragraph.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, selection: { ...base, start: { ...base.start, offset: base.end.offset } } },
      content: [{ type: 'text', text: 'Empty selection.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, selection: { ...base,
        start: { ...base.start, offset: start + 1 }, end: { ...base.start, offset: start + 2 }, quote: '\ude00',
      } }, content: [{ type: 'text', text: 'Isolated low surrogate.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    await expect(client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor: { ...anchor, selection: { ...base,
        end: { ...base.start, offset: start + 1 }, quote: '\ud83d',
      } }, content: [{ type: 'text', text: 'Isolated high surrogate.' }],
    }, 'pl')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('creating, replying to, and resolving a field thread preserves content and revisions while another editor holds a field lease', () =>
  scenario(async ({ dashboard, replicaDashboard, sql }) => {
    const client = await dashboard()
    const editor = await replicaDashboard()
    let { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Lock fixture', sections: [{ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Saved value.' }] }] } }],
    } })
    document = (await client.updateDocument('selectionStory', document.id, { locale: 'pl', scope: 'localized',
      expectedVersion: document.version, data: { title: 'Lock fixture with history' } })).document
    await client.lifecycleAction('selectionStory', document.id, 'publish', { locale: 'pl', expectedVersion: document.version })
    document = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const published = () => client.getDocument('selectionStory', document.id, 'pl', undefined, 'published')
    const publicBefore = await published()
    expect(publicBefore.document.sections).toEqual(document.sections)
    const [{ table_name: revisionTable }] = await sql`SELECT table_name FROM information_schema.tables
      WHERE table_schema='public' AND table_name ILIKE '%selection%revisions'`
    expect(revisionTable).toBeTruthy()
    const revisions = () => sql.unsafe(`SELECT * FROM "${revisionTable}" WHERE document_id=$1 ORDER BY created_at, id`, [document.id])
    const revisionBefore = await revisions()
    const row = document.sections[0]
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + row.id, 'body'] }
    const clientId = crypto.randomUUID()
    const lease = await editor.coordinateDocument('selectionStory', document.id, {
      clientId, locale: 'pl', action: 'acquire', paths: [['title']],
    })
    expect(lease.leases.find(item => item.mine && item.path[0] === 'title')).toBeTruthy()
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'While editing.' }],
    }, 'pl')
    const root = (await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'reply', threadId, content: [{ type: 'text', text: 'Reply while editing.' }],
    }, 'pl')
    const refreshed = (await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'resolve', threadId, version: refreshed.version,
    }, 'pl')
    expect((await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread.resolvedAt).toBeTruthy()
    expect((await client.getDocument('selectionStory', document.id, 'pl')).document).toMatchObject({
      version: document.version, updatedAt: document.updatedAt, sections: document.sections,
    })
    expect(await revisions()).toEqual(revisionBefore)
    expect(await published()).toEqual(publicBefore)
    expect(root.anchor).toEqual(anchor)
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('field threads survive trash and restore and are removed with replies on permanent purge', () =>
  scenario(async ({ dashboard, sql }) => {
    const client = await dashboard()
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Retention fixture', sections: [{ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Retain this.' }] }] } }],
    } })
    const row = document.sections[0]
    const anchor = { scope: 'localized', locale: 'pl', path: ['sections', '@' + row.id, 'body'] }
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Root.' }],
    }, 'pl')
    await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'reply', threadId, content: [{ type: 'text', text: 'Reply.' }],
    }, 'pl')
    const before = await sql`SELECT id, anchor, anchor_key FROM public.editorial_comment_threads WHERE id=${threadId}`
    const moved = await client.moveToTrash('selectionStory', document.id, document.version)
    expect(moved.trashReceipt).toBeTruthy()
    expect(await sql`SELECT id, anchor, anchor_key FROM public.editorial_comment_threads WHERE id=${threadId}`).toEqual(before)
    expect(await sql`SELECT count(*)::int AS count FROM public.editorial_comments WHERE thread_id=${threadId}`).toEqual([{ count: 2 }])
    expect(await client.restoreTrash({ model: 'selectionStory', id: document.id,
      trashedAt: moved.trashReceipt.trashedAt, expectedVersion: moved.trashReceipt.version })).toBe(true)
    expect((await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread).toMatchObject({ anchor })
    const restored = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const purged = await client.moveToTrash('selectionStory', document.id, restored.version)
    const trash = await client.listTrash({ model: 'selectionStory', pagination: { limit: 20 } })
    const entry = trash.results.find(item => item.id === document.id)
    const impact = await client.previewImpact({ model: 'selectionStory', id: document.id, operation: 'purge' })
    await client.purgeTrash({ model: 'selectionStory', id: document.id, trashedAt: purged.trashReceipt.trashedAt,
      expectedVersion: purged.trashReceipt.version, impactToken: impact.token })
    expect(await sql`SELECT count(*)::int AS count FROM public.editorial_comment_threads WHERE id=${threadId}`).toEqual([{ count: 0 }])
    expect(entry).toBeTruthy()
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('inline and field discussions share field counts and keep stable paged thread identities', () =>
  scenario(async ({ dashboard, replicaDashboard, sql, owner }) => {
    const client = await dashboard()
    const phrase = 'The same phrase.'
    const body = { type: 'doc', content: [0, 1].map(() => ({ type: 'paragraph', content: [{ type: 'text', text: phrase }] })) }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: {
      title: 'Selection fixture', sections: [{ body }, { body }],
    } })
    const row = document.sections[1]
    const current = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const blocks = current.sections.find(item => item.id === row.id).body.content
    const field = { scope: 'localized', locale: 'pl', path: ['sections', '@' + row.id, 'body'] }
    const inline = blocks.map(block => ({ ...field, selection: { version: 1, sourceVersion: current.version, sourceUpdatedAt: current.updatedAt,
      start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: phrase.length },
      quote: phrase, before: '', after: '',
    } }))
    const legacy = []
    for (const anchor of [{ scope: 'document' }, field]) {
      // Populate the pre-selection storage shape without using the new writer.
      const threadId = crypto.randomUUID()
      const key = anchor.scope === 'document' ? 'document' : JSON.stringify(['localized', 'pl', field.path])
      await sql`INSERT INTO public.editorial_comment_threads (id, model, document_id, anchor_key, anchor, created_at)
        VALUES (${threadId}, 'selectionStory', ${document.id}, ${key}, ${JSON.stringify(anchor)}, now())`
      await sql`INSERT INTO public.editorial_comments (id, thread_id, is_root, author, content, created_at)
        VALUES (${crypto.randomUUID()}, ${threadId}, true, ${JSON.stringify({ id: owner.id, name: 'Owner' })},
          ${JSON.stringify([{ type: 'text', text: 'Legacy discussion.' }])}, now())`
      legacy.push({ threadId, anchor })
    }
    const reopened = await replicaDashboard()
    for (const { threadId, anchor } of legacy) {
      expect((await reopened.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread.anchor).toEqual(anchor)
    }
    expect(await reopened.commentCounts('selectionStory', document.id, 'draft', undefined, 'pl')).toMatchObject({ total: 2 })
    const ids = [legacy[1].threadId]
    async function add(anchor) {
      ids.push((await client.changeComment('selectionStory', document.id, 'draft', {
        action: 'create', anchor, content: [{ type: 'text', text: 'Discuss this saved field.' }],
      }, 'pl')).threadId)
    }
    const counts = () => client.commentCounts('selectionStory', document.id, 'draft', undefined, 'pl')
    for (const anchor of inline) await add(anchor)
    expect((await counts()).fields[JSON.stringify(['localized', 'pl', field.path])]).toBe(3)
    const target = (await client.commentThread('selectionStory', document.id, 'draft', ids[1], undefined, 'pl')).thread
    await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'resolve', threadId: target.id, version: target.version,
    }, 'pl')
    expect((await counts()).fields[JSON.stringify(['localized', 'pl', field.path])]).toBe(2)
    const resolved = (await client.commentThread('selectionStory', document.id, 'draft', target.id, undefined, 'pl')).thread
    await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'reopen', threadId: resolved.id, version: resolved.version,
    }, 'pl')
    expect((await counts()).fields[JSON.stringify(['localized', 'pl', field.path])]).toBe(3)
    for (let index = 0; index < 20; index++) await add(field)
    expect(await counts()).toMatchObject({ total: 24, fields: { [JSON.stringify(['localized', 'pl', field.path])]: 23 } })
    const options = { stage: 'draft', locale: 'pl', scope: 'fields', status: 'all', anchor: field, offset: 0 }
    const first = await client.commentThreads('selectionStory', document.id, options)
    const second = await client.commentThreads('selectionStory', document.id, { ...options, offset: 20 })
    expect(first.items).toHaveLength(20)
    expect(first.next).toBe(20)
    expect(second.items).toHaveLength(3)
    expect(new Set([...first.items, ...second.items].map(item => item.id))).toEqual(new Set(ids))

  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('Rich Text comment mapping commits with its source version and rolls back invalid mappings', () =>
  scenario(async ({ dashboard, replicaDashboard, services: { api } }) => {
    const client = await dashboard()
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep 1923 here.' }] }] }
    const { document } = await client.createDocument('selectionStory', { locale: 'pl', data: { title: 'Mapped selection', body } })
    const current = (await client.getDocument('selectionStory', document.id, 'pl')).document
    const block = current.body.content[0]
    const anchor = { scope: 'localized', locale: 'pl', path: ['body'], selection: {
      version: 1, sourceVersion: current.version, sourceUpdatedAt: current.updatedAt,
      start: { blockId: block.attrs.id, offset: 5 }, end: { blockId: block.attrs.id, offset: 9 }, quote: '1923', before: '', after: ' here.',
    } }
    const { threadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Keep this highlight.' }],
    }, 'pl')
    const { threadId: hiddenThreadId } = await client.changeComment('selectionStory', document.id, 'draft', {
      action: 'create', anchor, content: [{ type: 'text', text: 'This thread is not mapped by the editor.' }],
    }, 'pl')
    const nextBody = { ...current.body, content: [{ ...block, content: [{ type: 'text', text: 'Added. Keep 1923 here.' }] }] }
    const key = JSON.stringify(['localized', 'pl', ['body']])
    const moved = await client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: current.version, data: { body: nextBody },
      selectionMappingKeys: [key],
      selectionMappings: [{ key, threadId, selection: { start: { blockId: block.attrs.id, offset: 12 }, end: { blockId: block.attrs.id, offset: 16 }, quote: '1923', before: 'Added. Keep ', after: ' here.' } }],
    })
    const thread = (await client.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    expect(thread.anchor.selection).toMatchObject({ sourceVersion: moved.document.version, sourceUpdatedAt: moved.document.updatedAt,
      start: { offset: 12 }, end: { offset: 16 }, quote: '1923' })
    const detached = (await client.commentThread('selectionStory', document.id, 'draft', hiddenThreadId, undefined, 'pl')).thread
    expect(detached).toMatchObject({ detached: true, originalQuote: '1923', anchor: { scope: 'localized', path: ['body'] } })
    expect(detached.anchor).not.toHaveProperty('selection')
    const before = (await client.getDocument('selectionStory', document.id, 'pl')).document
    await expect(client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: before.version, data: { title: 'Must roll back', body: before.body },
      selectionMappingKeys: [JSON.stringify(['localized', 'en', ['body']])],
    })).rejects.toThrow()
    expect((await client.getDocument('selectionStory', document.id, 'pl')).document.version).toBe(before.version)
    const invalidBody = { ...before.body, content: [{ ...before.body.content[0], content: [{ type: 'text', text: 'Changed.' }] }] }
    await expect(client.updateDocument('selectionStory', document.id, {
      locale: 'pl', scope: 'localized', expectedVersion: before.version, data: { body: invalidBody },
      selectionMappings: [{ key, threadId, selection: { start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: 4 }, quote: '1923', before: '', after: '' } }],
    })).rejects.toThrow()
    expect((await client.getDocument('selectionStory', document.id, 'pl')).document).toMatchObject({ version: before.version, body: before.body })

    const duplicate = { type: 'paragraph', content: [{ type: 'text', text: '1923' }] }
    await api.update({ model: 'selectionStory', id: document.id, locale: 'pl', expectedVersion: before.version,
      data: { body: { type: 'doc', content: [duplicate, { ...duplicate }] } } })
    const replica = await replicaDashboard()
    const ambiguous = (await replica.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    expect(ambiguous).toMatchObject({ detached: true, originalQuote: '1923' })
    expect(ambiguous.anchor).not.toHaveProperty('selection')
    const after = (await replica.getDocument('selectionStory', document.id, 'pl')).document
    const chosen = after.body.content[1].attrs.id
    expect(chosen).not.toBe(after.body.content[0].attrs.id)
    const reattach = {
      action: 'reattach', threadId, version: ambiguous.version,
      anchor: { ...anchor, selection: { ...anchor.selection, sourceVersion: after.version, sourceUpdatedAt: after.updatedAt,
        start: { blockId: chosen, offset: 0 }, end: { blockId: chosen, offset: 4 }, before: '', after: '' } },
    }
    const race = await Promise.allSettled([client.changeComment('selectionStory', document.id, 'draft', reattach, 'pl'),
      replica.changeComment('selectionStory', document.id, 'draft', reattach, 'pl')])
    expect(race.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(race.find(result => result.status === 'rejected')?.reason).toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    const recovered = (await replica.commentThread('selectionStory', document.id, 'draft', threadId, undefined, 'pl')).thread
    expect(recovered).toMatchObject({ id: threadId, anchor: reattach.anchor, root: { content: [{ type: 'text', text: 'Keep this highlight.' }] } })
    expect((await replica.getDocument('selectionStory', document.id, 'pl')).document.version).toBe(after.version)
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [selectionStory] })
)

test('maps a shared selection through the ordinary update of an unlocalized document', () => {
  const model = 'sharedSelectionStory'
  const story = Model({
    name: model,
    localization: 'none',
    lifecycle: { drafts: true, revisions: true },
    schema: { body: richText({ required: false }) },
  })
  return scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const { document } = await client.createDocument(model, {
      data: { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep 1923.' }] }] } },
    })
    const paragraph = document.body.content[0]
    const point = offset => ({ blockId: paragraph.attrs.id, offset })
    const selection = { start: point(5), end: point(9), quote: '1923', before: 'Keep ', after: '.' }
    const { threadId } = await client.changeComment(model, document.id, 'draft', {
      action: 'create',
      anchor: { scope: 'shared', path: ['body'], selection: {
        ...selection, version: 1, sourceVersion: document.version, sourceUpdatedAt: document.updatedAt,
      } },
      content: [{ type: 'text', text: 'Keep this selection.' }],
    })
    const key = JSON.stringify(['shared', null, ['body']])
    const { document: saved } = await client.updateDocument(model, document.id, {
      expectedVersion: document.version,
      data: { body: { type: 'doc', content: [{ ...paragraph, content: [{ type: 'text', text: 'Still keep 1923.' }] }] } },
      selectionMappings: [{ key, threadId, selection: { ...selection, start: point(11), end: point(15), before: 'Still keep ' } }],
    })
    const { thread } = await client.commentThread(model, document.id, 'draft', threadId)
    expect(thread.anchor.selection).toMatchObject({
      start: point(11), end: point(15), quote: '1923', sourceVersion: saved.version,
    })
    expect(thread).not.toHaveProperty('mappedVersion')
    expect(thread).not.toHaveProperty('detachedQuote')

    const ambiguous = 'Still keep 1923. Also 1923.'
    const copiedOffset = ambiguous.lastIndexOf('1923')
    const appended = await client.updateDocument(model, document.id, {
      expectedVersion: saved.version,
      data: { body: { type: 'doc', content: [{ ...paragraph, content: [{ type: 'text', text: ambiguous }] }] } },
      selectionMappings: [{ key, threadId, selection: {
        ...selection, start: point(copiedOffset), end: point(copiedOffset + 4), before: 'Also ',
      } }],
    })
    expect(appended.document.version).toBe(saved.version + 1)
    const rejected = (await client.commentThread(model, document.id, 'draft', threadId)).thread
    expect(rejected).toMatchObject({ detached: true, originalQuote: '1923' })
    expect(rejected.anchor).not.toHaveProperty('selection')
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name }, allows: () => true, mentionable: async () => [],
  }), undefined, { models: [story] })
})
