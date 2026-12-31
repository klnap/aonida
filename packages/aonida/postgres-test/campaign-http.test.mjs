import { expect, test } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { provisionCache } from '../src/database/postgres/content-cache.js'
import { customScenario, indexSearch } from './testing/management.mjs'

const page = Model({
  name: 'campaignPage', localization: 'none', lifecycle: { drafts: true, revisions: true },
  content: { public: true }, search: { fields: { title: 'high' } },
  schema: { title: text({ required: true, content: { public: true, search: true } }) },
})

test('an author can prepare private content without publishing or impersonating a publisher', () =>
  customScenario([page], async ({ request, anonymous, services, owner, authentication, password, login, sql, url }) => {
    await provisionCache(url, compileAppSchema({ models: [page] }))
    await indexSearch({ sql, url }, [page])
    const cacheVersions = () => sql`SELECT model, slot, token FROM public.aonida_cache_versions ORDER BY model, slot`
    const before = await cacheVersions()
    const access = services.accessManagement
    const email = 'campaign-author@example.test'
    const role = await access.createRole({ name: 'Campaign writer', actorId: owner.id,
      permissions: ['documents:read', 'documents:write', 'model.campaignpage:read', 'model.campaignpage:create',
        'field.campaignpage.title:read', 'field.campaignpage.title:write'] })
    const invitation = await access.createInvitation({ email, roleIds: [role.id], expiresInDays: 1, actorId: owner.id })
    const names = { firstName: 'Campaign', lastName: 'Writer' }
    const userId = await authentication.establishInvitedAccount({ ...names, email, password })
    await access.acceptInvitation({ ...names, token: invitation.token, userId })
    const author = await login(email)
    const { release } = await author('content-releases', 'POST', { name: 'Winter', entries: [] }, 201)
    const route = 'content-releases/' + release.id + '/campaign'
    const add = { action: 'add', expectedVersion: release.version, model: 'campaignPage', scope: 'document', from: { kind: 'new' } }
    await anonymous(route, 'POST', add, 401)
    await author(route, 'POST', { ...add, actorId: owner.id }, 400)
    const { member } = await author(route, 'POST', add)
    expect(member.author).toBe(userId)
    const edit = { action: 'patch', memberId: member.id, expectedMemberVersion: member.version, patch: { title: 'Private winter' } }
    const saved = await author(route, 'POST', edit)
    expect(saved.member.snapshot.values.title).toBe('Private winter')
    expect(await services.api.find({ model: 'campaignPage', search: 'winter', pagination: { total: true } }))
      .toMatchObject({ results: [], pagination: { total: { items: 0 } } })
    expect(await sql`SELECT field FROM public.aonida_search_entries WHERE document_id = ${member.documentId}`).toEqual([])
    expect(await cacheVersions()).toEqual(before)
    await author(route, 'POST', edit, 409)
    await author('content-releases/' + release.id + '/publish', 'POST', { expectedVersion: saved.releaseVersion }, 403)
    expect((await request('content-releases')).results.map(item => item.id)).not.toContain(release.id)
    await access.assignRoles({ userId, roleIds: [], actorId: owner.id })
    await author(route, 'POST', { action: 'read', memberId: member.id }, 403)
  }))
