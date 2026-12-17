import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

async function scheduledRelease(client) {
  const { document } = await client.createDocument('categories', {
    locale: 'en',
    data: { name: 'Embargo', slug: 'embargo', identifier: 'embargo' },
  })
  const draft = await client.createContentRelease({
    name: 'Tomorrow',
    entries: [
      {
        model: 'categories',
        documentId: document.id,
        operation: 'publish',
        locales: ['en'],
        expectedVersion: document.version,
        includeShared: true,
      },
    ],
  })
  const release = await client.scheduleContentRelease(
    draft.id,
    draft.version,
    new Date(Date.now() + 86400000).toISOString(),
    'UTC',
  )
  return { release, document }
}

for (const status of ['scheduled', 'executing']) {
  test(
    'immediate publication cannot take over a ' + status + ' release',
    () =>
      scenario(async ({ dashboard, services, sql }) => {
        const client = await dashboard()
        const { release, document } = await scheduledRelease(client)
        if (status === 'executing') {
          await sql`UPDATE aonida_publication.cms_content_release SET status='executing',version=version+1 WHERE id=${release.id}`
        }
        const before = await client.getContentRelease(release.id)
        expect(before.status).toBe(status)
        const job = await services.jobs.get(release.executionId)
        expect(job.status).toBe('queued')
        await expect(client.publishContentRelease(before.id, before.version)).rejects.toMatchObject(
          { status: 400, code: 'INVALID_OPERATION' },
        )
        expect(await client.getContentRelease(release.id)).toEqual(before)
        expect(await services.jobs.get(release.executionId)).toEqual(job)
        expect(
          await services.api.findById({
            model: 'categories',
            id: document.id,
            locale: 'en',
            stage: 'published',
          }),
        ).toBeNull()
      }),
    60000,
  )
}
