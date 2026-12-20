import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const model = 'categories',
  path = 'models/categories/documents'
const list = ({ page, limit, ...options } = {}) =>
  path + '?' + new URLSearchParams({ locale: 'en', stage: 'draft', pagination: JSON.stringify({ page, limit, total: true }), ...options })
const filter = (where) => JSON.stringify(where)
async function seed(api) {
  const docs = []
  for (const name of ['North', 'East', 'South']) {
    const slug = name.toLowerCase()
    docs.push(await api.create({ model, locale: 'en', data: { name, slug, identifier: slug } }))
  }
  return docs
}
test(
  'Management filters and sorts before paging, with projections that retain identity and concurrency tokens',
  () =>
    scenario(async ({ request, services: { api } }) => {
      const [north, east, south] = await seed(api)
      const options = {
        sort: '-name',
        limit: 1,
        fields: 'name',
        where: filter({ or: [{ name: { eq: 'South' } }, { name: { eq: 'East' } }] }),
      }
      for (const [page, expected] of [
        [1, south],
        [2, east],
      ]) {
        const result = await request(list({ ...options, page }))
        expect(result).toMatchObject({
          pagination: { page, limit: 1, total: { items: 2 } },
          results: [
            { id: expected.id, locale: 'en', version: expected.version, name: expected.name },
          ],
        })
        expect(result.results[0]).not.toHaveProperty('slug')
        expect(result.results[0]).not.toHaveProperty('identifier')
      }
      expect(await request(list({ ...options, page: 3 }))).toMatchObject({ results: [], pagination: { total: { items: 2 } } })
      expect(await request(list({ locale: 'pl' }))).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      expect(await request(list({ stage: 'published' }))).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      expect((await request(path + '/' + north.id + '?locale=en')).document).toMatchObject({
        id: north.id,
        slug: 'north',
      })
    }),
  30000,
)

test(
  'Management rejects malformed and excessive filters without changing subsequent results',
  () =>
    scenario(async ({ request, services: { api } }) => {
      await seed(api)
      for (const options of [
        { page: 1000001 },
        { limit: 101 },
        { fields: 'name,name' },
        { fields: 'name,' },
        { fields: 'unregistered' },
        { where: '[' },
        { where: '[]' },
        { where: filter({ name: { eq: 'ł'.repeat(4096) } }) },
        { where: filter({ or: Array(2049).fill(0) }) },
        { sort: 'name,' },
        { sort: Array(9).fill('id').join(',') },
      ]) {
        const result = await request(list(options), 'GET', undefined, 400)
        expect(result.error.code).toBe('page' in options || 'limit' in options ? 'INVALID_PAGINATION' : 'QUERY_VALIDATION_ERROR')
      }
      expect(
        (await request(list({ limit: 100, sort: 'name' }))).results.map((item) => item.name),
      ).toEqual(['East', 'North', 'South'])
    }),
  30000,
)

test(
  'restricted editors cannot query omitted fields through projections, sorting or nested conditions',
  () =>
    scenario(async ({ request, services, authentication, deliveries, login, password }) => {
      const [north] = await seed(services.api)
      const email = 'partial@example.test'
      const permissions = ['documents:read', 'model.categories:read', 'field.categories.name:read']
      const { role } = await request('access/roles', 'POST', { name: 'Limited', permissions }, 201)
      await request(
        'access/invitations',
        'POST',
        { email, roleIds: [role.id], expiresInDays: 1 },
        201,
      )
      const identity = { firstName: 'Desk', lastName: 'Reader' }
      const userId = await authentication.establishInvitedAccount({ email, ...identity, password })
      await services.accessManagement.acceptInvitation({
        token: deliveries[0].token,
        userId,
        ...identity,
      })
      const member = await login(email)
      const allowed = list({ sort: 'name', where: filter({ name: { eq: 'North' } }) })
      const result = await member(allowed)
      expect(result.results).toMatchObject([{ id: north.id, name: 'North' }])
      expect(result.results[0]).not.toHaveProperty('slug')
      for (const options of [
        { fields: 'slug' },
        { sort: '-slug' },
        { where: filter({ or: [{ name: { eq: 'North' } }, { slug: { eq: 'south' } }] }) },
      ]) {
        expect((await member(list(options), 'GET', undefined, 403)).error.code).toBe('FORBIDDEN')
      }
      expect((await member(allowed)).results).toEqual(result.results)
      await request('access/roles/' + role.id, 'PUT', {
        name: role.name,
        expectedVersion: role.version,
        permissions: [...permissions, 'field.categories.slug:read'],
      })
      expect((await member(list({ fields: 'slug', sort: 'slug', limit: 1 }))).results).toMatchObject([
        { slug: 'east' },
      ])
    }),
  30000,
)
