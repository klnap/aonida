import { expect, test } from 'vite-plus/test'
import { Model, media, text } from '../src/models/declarations.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { scenario } from './testing/management.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

function models() {
  const asset = Model({
    name: 'asset', localization: 'none', upload: { mimeTypes: ['image/png'] },
    schema: { title: text({ required: false }) },
  })
  const article = Model({
    name: 'story', localization: 'field',
    schema: { title: text({ localized: true }), cover: media({ to: 'asset', localized: true }) },
  })
  return [asset, article]
}

test('a localized cover, reviewer mention and inbox intent commit or roll back together', async () => {
  await scenario(async ({ services, owner, sql, authentication, password, login }) => {
    const access = services.accessManagement
    const email = 'reviewer@example.test'
    const actorId = owner.id
    const role = await access.createRole({ name: 'Reviewer', actorId,
      permissions: ['documents:read', 'model.story:read', 'field.story.title:read'] })
    const invite = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 1, actorId })
    const names = { firstName: 'Story', lastName: 'Reviewer' }
    const userId = await authentication.establishInvitedAccount({ ...names, email, password })
    await access.acceptInvitation({ ...names, token: invite.token, userId })
    const session = await login(email)
    const inbox = () => session('/api/admin/notifications?type=comment.mentioned')
    const { document } = await services.media.upload({
      model: 'asset', filename: 'cover.png', contentType: 'image/png', body: new Blob([png]).stream(), data: {},
    })
    const cover = { model: 'asset', assetId: document.id }
    const model = 'story', locale = 'pl'
    const save = reject => services.api.transaction(async (api, transaction) => {
      const { id } = await api.create({ model, locale, data: { title: 'Private draft', cover } })
      const anchor = { scope: 'localized', locale, path: ['title'] }
      const threadId = crypto.randomUUID(), commentId = crypto.randomUUID()
      const author = { id: 'user:' + owner.id, name: 'Owner' }
      const recipient = 'user:' + userId
      await transaction.comments.create({ model, id, threadId, anchor, root: {
        id: commentId, author, content: [{ type: 'mention', id: recipient }],
        createdAt: new Date().toISOString(), editedAt: null, version: 1,
      } })
      const resource = { kind: 'document.comment', model, id, locale, stage: 'draft', threadId, commentId, anchor }
      const sent = await services.notifications.send({
        type: 'comment.mentioned', actorId: author.id, recipients: [recipient], data: {}, resource,
        idempotencyKey: commentId + ':comment.mentioned',
      }, { transaction })
      expect(sent.created).toBe(1)
      if (reject) throw Error('Reject review')
      return resource
    })
    // Remove one required capability from this transaction only, before any write.
    for (const [capability, code] of [
      ['media', 'UNSUPPORTED_DATABASE_CAPABILITY'],
      ['localization', 'DATABASE_ADAPTER_ERROR'],
    ]) {
      await expect(services.api.transaction(async (api, transaction) => {
        const original = transaction.savepoint
        try {
          transaction.savepoint = work => original.call(transaction, tx => work({ ...tx, [capability]: undefined }))
          await api.create({ model, locale, data: { title: 'Unavailable', cover } })
        } finally {
          transaction.savepoint = original
        }
      })).rejects.toMatchObject({ code })
    }
    // A configured inbox that cannot persist its intent must abort the whole edit.
    await sql`ALTER TABLE public.cms_notifications ADD CONSTRAINT reject_mention CHECK (type <> 'comment.mentioned')`
    try {
      await expect(save(false)).rejects.toMatchObject({ code: 'DATABASE_TRANSACTION_ERROR' })
    } finally {
      await sql`ALTER TABLE public.cms_notifications DROP CONSTRAINT reject_mention`
    }
    const committed = await save(false)
    await expect(save(true)).rejects.toThrow('Reject review')
    expect((await services.api.find({ model, locale })).results).toHaveLength(1)
    expect(await services.api.findById({ model, id: committed.id, locale })).toMatchObject({ cover })
    expect(await sql`SELECT owner_id, locale FROM public.media_reference WHERE asset_id=${document.id}`)
      .toEqual([{ owner_id: committed.id, locale }])
    expect(await sql`SELECT id, document_id FROM public.editorial_comment_threads WHERE model=${model}`)
      .toEqual([{ id: committed.threadId, document_id: committed.id }])
    expect(await sql`SELECT resource, data FROM public.cms_notifications WHERE recipient_id=${userId}`)
      .toEqual([{ resource: committed, data: {} }])
    expect((await services.jobs.list()).results).toEqual([])
    const visible = await inbox()
    expect(JSON.stringify(visible)).not.toContain('Private draft')
    expect(visible).toMatchObject({ unreadCount: 1, items: [{ resource: committed }] })
    await access.assignRoles({ actorId, userId, roleIds: [] })
    expect(await inbox()).toMatchObject({ unreadCount: 0, items: [] })
  }, [], undefined, (_request, actor) => ({
    actor: { id: actor.id, name: actor.name },
    allows: (_subject, action) => action === 'read',
  }), { storage: { media: fakeStorage('images').adapter } }, { models: models() })
}, 30000)

test('live installations resolve localized covers against their own policy and storage', async () => {
  const installation = exercise => scenario(exercise, [], undefined, undefined,
    { storage: { media: fakeStorage('images').adapter } }, { models: models() })
  const save = async ({ request, services }, locale) => {
    await request('models/story/locales', 'PUT', {
      policy: { mode: 'selected', locales: [locale] }, expectedPolicy: { mode: 'all' },
    })
    const bytes = Buffer.concat([png, Buffer.from(locale)])
    const { document } = await services.media.upload({
      model: 'asset', filename: 'cover.png', contentType: 'image/png', body: new Blob([bytes]).stream(), data: {},
    })
    const cover = { model: 'asset', assetId: document.id }
    const { id } = await services.api.create({ model: 'story', locale, data: { title: locale, cover } })
    return async () => {
      expect(await services.api.findById({ model: 'story', id, locale })).toMatchObject({ title: locale, cover })
      const file = await services.media.get({ model: 'asset', id: document.id })
      expect(Buffer.from(await new Response(file.body).arrayBuffer())).toEqual(bytes)
      expect(await request('models/story/locales')).toMatchObject({ effectiveLocales: [locale] })
    }
  }
  await installation(async first => {
    const readFirst = await save(first, 'pl')
    await installation(async second => {
      const readSecond = await save(second, 'en')
      await Promise.all([readFirst(), readSecond()])
    })
    await readFirst()
  })
}, 60000)
