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
          await sql`UPDATE public.cms_content_release SET status='executing',version=version+1 WHERE id=${release.id}`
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
        await sql`UPDATE public.cms_content_release SET status='executing',version=version+${claims},scheduled_at=clock_timestamp(),history=jsonb_build_array(jsonb_build_object('id',execution_id::text,'status','running','startedAt',${startedAt}::text)) WHERE id=${release.id}`
        await sql`UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${release.executionId}`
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

test(
  'a replaced publisher cannot fail the newer claim after its document write rolls back',
  () =>
    scenario(async ({ dashboard, services, sql }) => {
      const client = await dashboard()
      const { release, document } = await scheduledRelease(client)
      await sql`UPDATE public.cms_content_release SET scheduled_at=clock_timestamp() WHERE id=${release.id}`
      await sql`UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${release.executionId}`
      let worker
      try {
        await sql.begin(async (tx) => {
          await tx`SELECT id FROM public.categories WHERE id=${document.id} FOR UPDATE`
          worker = services.jobs.processBatch({ limit: 10 })
          const deadline = AbortSignal.timeout(10000)
          while (
            !(
              await tx`SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`
            ).length
          )
            deadline.throwIfAborted()
          // Simulate the replacement worker taking the lease and reclaiming this execution.
          const claims =
            await tx`UPDATE public.cms_content_release SET version=version+1 WHERE id=${release.id} AND status='executing' AND execution_id=${release.executionId} RETURNING version`
          expect(claims).toHaveLength(1)
          await tx`UPDATE public.cms_job_execution SET lease_owner=gen_random_uuid() WHERE id=${release.executionId}`
        })
      } finally {
        await worker
      }
      const current = await client.getContentRelease(release.id)
      expect(current).toMatchObject({
        status: 'executing',
        version: release.version + 2,
        history: [{ status: 'running', id: release.executionId }],
      })
      expect(
        await services.api.findById({
          model: 'categories',
          id: document.id,
          locale: 'en',
          stage: 'published',
        }),
      ).toBeNull()
      await sql`UPDATE public.cms_job_execution SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${release.executionId}`
      await services.jobs.processBatch({ limit: 10 })
      expect(await client.getContentRelease(release.id)).toMatchObject({
        status: 'completed',
        history: [{ status: 'succeeded', id: release.executionId }],
      })
      expect(
        await services.api.findById({
          model: 'categories',
          id: document.id,
          locale: 'en',
          stage: 'published',
        }),
      ).toMatchObject({ name: 'Embargo' })
    }),
  60000,
)

test(
  'failed release commits roll back publication and expose no database details in history',
  () =>
    scenario(async ({ dashboard, services, sql }) => {
      const client = await dashboard()
      const { release, document } = await scheduledRelease(client)
      await sql.unsafe(`CREATE FUNCTION reject_release_commit() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF NEW.status='completed' THEN RAISE EXCEPTION 'private-database-detail'; END IF;
 RETURN NEW;
 END $$;
 CREATE TRIGGER reject_release_commit BEFORE UPDATE ON public.cms_content_release FOR EACH ROW EXECUTE FUNCTION reject_release_commit()`)
      await sql`UPDATE public.cms_content_release SET scheduled_at=clock_timestamp() WHERE id=${release.id}`
      await sql`UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${release.executionId}`
      await services.jobs.processBatch({ limit: 10 })
      const failed = await client.getContentRelease(release.id)
      expect(failed).toMatchObject({
        status: 'failed',
        history: [{ status: 'failed' }],
        execution: { status: 'failed' },
      })
      expect(
        await services.api.findById({
          model: 'categories',
          id: document.id,
          locale: 'en',
          stage: 'published',
        }),
      ).toBeNull()
      expect(JSON.stringify(failed)).not.toContain('private-database-detail')
      expect(JSON.stringify(await client.listContentReleases({ status: 'failed' }))).not.toContain(
        'private-database-detail',
      )
      await sql.unsafe(
        'DROP TRIGGER reject_release_commit ON public.cms_content_release',
      )
      const retried = await client.retryContentRelease(release.id, failed.version)
      expect(retried).toMatchObject({
        status: 'completed',
        history: [{ status: 'failed' }, { status: 'succeeded' }],
      })
      expect(retried.failure).toBeUndefined()
      expect(
        (
          await services.api.findById({
            model: 'categories',
            id: document.id,
            locale: 'en',
            stage: 'published',
          })
        ).name,
      ).toBe('Embargo')
    }),
  60000,
)

test(
  'a lost job acknowledgement returns the committed result without publishing again',
  () =>
    scenario(async ({ dashboard, services, sql }) => {
      const client = await dashboard()
      const { release, document } = await scheduledRelease(client)
      await sql.unsafe(`
        CREATE FUNCTION interrupt_ack() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.status = 'completed' THEN
            UPDATE public.cms_job_execution SET lease_owner = gen_random_uuid()
              WHERE id = NEW.execution_id;
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER interrupt_ack AFTER UPDATE ON public.cms_content_release
          FOR EACH ROW EXECUTE FUNCTION interrupt_ack()`)
      await sql`UPDATE public.cms_content_release SET scheduled_at=clock_timestamp() WHERE id=${release.id}`
      await sql`UPDATE public.cms_job_execution SET scheduled_at=clock_timestamp() WHERE id=${release.executionId}`
      await services.jobs.processBatch({ limit: 10 })
      const committed = await client.getContentRelease(release.id)
      expect(committed).toMatchObject({
        status: 'completed',
        history: [{ id: release.executionId, status: 'succeeded' }],
        execution: { status: 'running' },
      })
      const revisions = () =>
        sql`SELECT id, version FROM public.categories_revisions WHERE document_id=${document.id} AND operation='publish' ORDER BY version`
      const before = await revisions()
      expect(before).toHaveLength(1)
      await sql`UPDATE public.cms_job_execution SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${release.executionId}`
      await services.jobs.processBatch({ limit: 10 })
      expect(await services.jobs.get(release.executionId)).toMatchObject({
        status: 'succeeded',
        attempts: 2,
        result: { outcome: 'published', entries: 1 },
      })
      expect(await revisions()).toEqual(before)
      const recovered = await client.getContentRelease(release.id)
      expect(recovered.version).toBe(committed.version)
      expect(recovered.history).toEqual(committed.history)
    }),
  60000,
)

test('the publication transaction protects the current publisher grant until completion', () =>
  scenario(async ({ services, sql, owner }) => {
    const document = await services.api.create({ model: 'categories', locale: 'en', data: { name: 'Grant', identifier: 'grant' } })
    const release = await services.contentReleases.create({ name: 'Grant race', entries: [{
      model: 'categories', documentId: document.id, operation: 'publish', locales: ['en'],
      expectedVersion: document.version, includeShared: true,
    }] }, owner.id)
    let worker
    try {
      await sql.begin(async tx => {
        await tx`SELECT id FROM public.categories WHERE id=${document.id} FOR UPDATE`
        worker = services.contentReleases.publish(release.id, release.version, owner.id)
        const deadline = AbortSignal.timeout(10000)
        while (!(await tx`SELECT pid FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`).length)
          deadline.throwIfAborted()
        await tx`SAVEPOINT probe_grant`
        await expect(tx`SELECT user_id FROM public.cms_administrators WHERE user_id=${owner.id} FOR UPDATE NOWAIT`)
          .rejects.toMatchObject({ code: '55P03' })
        await tx`ROLLBACK TO SAVEPOINT probe_grant`
      })
    } finally { await worker }
    expect(await services.contentReleases.get(release.id)).toMatchObject({ status: 'completed' })
    expect(await sql`SELECT user_id FROM public.cms_administrators WHERE user_id=${owner.id} FOR UPDATE NOWAIT`).toHaveLength(1)
  }), 60000)
