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

for (const [claims, changed] of [
  [2, false],
  [1, true],
]) {
  test(
    'release recovery after ' +
      claims +
      ' interrupted claims ' +
      (changed ? 'closes the original history entry on conflict' : 'publishes exactly once'),
    () =>
      scenario(async ({ dashboard, services, sql }) => {
        const client = await dashboard()
        const { release, document } = await scheduledRelease(client)
        const startedAt = '2026-01-01T00:00:00.000Z'
        await sql`UPDATE aonida_publication.cms_content_release SET status='executing',version=version+${claims},scheduled_at=clock_timestamp(),history=jsonb_build_array(jsonb_build_object('id',execution_id::text,'status','running','startedAt',${startedAt}::text)) WHERE id=${release.id}`
        await sql`UPDATE aonida_jobs.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${release.executionId}`
        if (changed)
          await services.api.update({
            model: 'categories',
            id: document.id,
            locale: 'en',
            expectedVersion: document.version,
            data: { name: 'Changed' },
          })
        await services.jobs.processBatch({ limit: 10 })
        const result = await client.getContentRelease(release.id)
        expect(result.status).toBe(changed ? 'conflict' : 'completed')
        expect(result.history).toEqual([
          expect.objectContaining({
            id: release.executionId,
            status: changed ? 'conflict' : 'succeeded',
            startedAt,
            completedAt: expect.any(String),
          }),
        ])
        const published = await services.api.findById({
          model: 'categories',
          id: document.id,
          locale: 'en',
          stage: 'published',
        })
        if (changed) expect(published).toBeNull()
        else expect(published.name).toBe('Embargo')
        expect((await services.jobs.get(release.executionId)).status).toBe(
          changed ? 'failed' : 'succeeded',
        )
      }),
    60000,
  )
}
