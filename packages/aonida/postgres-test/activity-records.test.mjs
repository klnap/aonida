import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const resource = { type: 'import', id: 'file-1' }
const action = 'feed.received'
const change = (key, value) => ({
  path: key.split('.').map((name) => ({ type: 'field', name })),
  before: { kind: 'value', value },
  after: { kind: 'value', value },
})
const query = { pagination: { total: true }, resourceType: resource.type, resourceId: resource.id, action }
test(
  'activity redaction protects hidden leaves, entire groups and aggregate before/after images on disk',
  () =>
    scenario(async ({ services: { api } }) => {
      const input = {
        resource,
        action,
        redactFields: ['private', 'contact.email', 'token'],
        changedFields: [
          'title',
          'private',
          'private.key',
          'privateKey',
          'contact.email',
          'token',
          'title',
        ],
        changes: [
          change('private.key', 'hidden child'),
          change('contact', { email: 'hidden parent' }),
          change('token', 'hidden exact'),
          change('privateKey', 'public prefix'),
          change('contact.name', 'public sibling'),
        ],
      }
      const result = await api.recordActivity(input)
      expect(result.changedFields).toEqual(['privateKey', 'title'])
      const stored = await api.findActivity(query)
      expect(stored.pagination.total.items).toBe(1)
      expect(JSON.stringify(stored.results)).not.toContain('hidden')
      const redacted = { before: { kind: 'redacted' }, after: { kind: 'redacted' } }
      expect(stored.results[0].changes).toMatchObject([
        redacted,
        redacted,
        redacted,
        input.changes[3],
        input.changes[4],
      ])
      expect(input.changes[0].before.value).toBe('hidden child')
      expect((await api.findActivity({ ...query, changedField: 'private.key' })).pagination.total.items).toBe(0)
      expect((await api.findActivity({ ...query, changedField: 'title' })).pagination.total.items).toBe(1)
    }),
  60000,
)

test(
  'activity retry preserves the original record and rejects invalid envelopes without persisting them',
  () =>
    scenario(async ({ services: { api } }) => {
      const first = await api.recordActivity({ resource, action, changedFields: ['title'] })
      const context = { operationId: first.operationId }
      expect(
        await api.recordActivity({ resource, action, context, changedFields: ['other'] }),
      ).toEqual(first)
      const other = await api.recordActivity({
        resource: { ...resource, id: 'file-2' },
        action,
        context,
      })
      expect(other.id).not.toBe(first.id)
      for (const invalid of [
        { action: 'content.purge' },
        { action: 'not-namespaced' },
        { resource: { type: ' ', id: 'item' } },
        { resource: { ...resource, id: 'a'.repeat(241) } },
        { resource: { ...resource, model: ' ' } },
        { locale: 'en' },
        { context: { source: 'unknown' } },
        { context: { actor: { type: 'guest' } } },
      ]) {
        await expect(api.recordActivity({ resource, action, ...invalid })).rejects.toMatchObject({
          code: 'INVALID_OPERATION',
        })
      }
      for (const invalid of [
        { resourceType: ' ' },
        { resourceId: '' },
        { resourceModel: ' ' },
        { locale: 'en' },
        { action: '' },
        { changedField: 'x'.repeat(241) },
        { fieldIdentity: [] },
        { fieldIdentity: ['@invalid'] },
        { from: 'invalid' },
        { from: first.createdAt, to: first.createdAt },
      ]) {
        await expect(api.findActivity(invalid)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      }
      expect(await api.findActivity({ resourceType: 'import', pagination: { total: true, limit: 1 } })).toMatchObject({
        pagination: { total: { items: 2, pages: 2 } },
      })
      expect((await api.findActivity(query)).results).toEqual([first])
    }),
  60000,
)
