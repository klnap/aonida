import { createContentHTTPAPI } from '../src/api/content-api.js'
import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const future = (minutes) => new Date(Date.now() + minutes * 60000).toISOString()
const model = 'categories'
const locale = 'en'

function publication(name, exercise) {
  test(
    name,
    () =>
      scenario(async ({ services, owner, sql, dashboard, authentication }) => {
        const { api, publicationSchedules: schedules, jobs } = services
        const draft = await api.create({ model, locale, data: { name: 'Reviewed' } })
        const key = { model, locale, id: draft.id }
        const live = () => api.findById({ ...key, stage: 'published' })
        async function review(action = 'publish', expectedVersion = draft.version) {
          const includeShared = action === 'publish'
          const { token } = await api.previewImpact({
            ...key,
            operation: action,
            ...(includeShared ? { includeShared } : {}),
          })
          return {
            model,
            documentId: draft.id,
            action,
            includeShared,
            expectedVersion,
            locales: [locale],
            startsAt: future(5),
            timeZone: 'Europe/Warsaw',
            impactTokens: [{ locale, token }],
          }
        }
        // Move both persisted clocks together so the real worker can claim just this phase.
        async function run(record, phase = 'start') {
          if (phase === 'end' || phase === 'expired') {
            await sql`UPDATE public.cms_publication_schedule SET starts_at=now()-interval '2 minutes', ends_at=now()-interval '1 minute' WHERE id=${record.id}::uuid`
          } else {
            await sql`UPDATE public.cms_publication_schedule SET starts_at=now()-interval '1 minute' WHERE id=${record.id}::uuid`
          }
          const execution = phase === 'end' ? record.endExecutionId : record.startExecutionId
          await sql`UPDATE public.cms_job_execution SET scheduled_at=now()-interval '1 minute' WHERE id=${execution}::uuid`
          await jobs.processBatch({ limit: 10 })
          return schedules.get(record.id)
        }
        await exercise({
          authentication,
          services,
          api,
          schedules,
          owner: owner.id,
          dashboard,
          draft,
          key,
          live,
          review,
          run,
          jobs,
          sql,
        })
      }),
    30000,
  )
}

publication(
  'a rescheduled window only withdraws its published snapshot at the replacement end',
  async ({ schedules, owner, review, run, live, jobs }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const active = await run(pending)
    expect(active).toMatchObject({ status: 'active', lastPhase: 'publish' })
    expect(await live()).toMatchObject({ name: 'Reviewed' })
    await expect(schedules.cancel(active.id, active.version, owner)).rejects.toMatchObject({
      code: 'CONCURRENCY_CONFLICT',
    })
    await expect(
      schedules.update(active.id, { expectedVersion: active.version, startsAt: future(3) }, owner),
    ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    const moved = await schedules.update(
      active.id,
      { expectedVersion: active.version, endsAt: future(20) },
      owner,
    )
    expect(moved.generation).toBe(2)
    expect(moved.endExecutionId).not.toBe(active.endExecutionId)
    expect((await jobs.get(active.endExecutionId)).status).toBe('cancelled')
    expect(await run(moved, 'end')).toMatchObject({
      status: 'completed',
      result: { outcome: 'unpublished' },
    })
    expect(await live()).toBeNull()
  },
)

publication(
  'a wholly missed window expires without making the draft visible',
  async ({ schedules, owner, review, run, live }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    expect(await run(pending, 'expired')).toMatchObject({
      status: 'expired',
      failure: { code: 'WINDOW_ELAPSED' },
    })
    expect(await run(pending, 'end')).toMatchObject({ status: 'expired' })
    expect(await live()).toBeNull()
  },
)

publication(
  'a newer draft invalidates the reviewed version and cannot be published by retry',
  async ({ api, schedules, owner, review, run, live, key, draft }) => {
    const pending = await schedules.create(await review(), owner)
    await api.update({ ...key, expectedVersion: draft.version, data: { name: 'Unreviewed' } })
    const conflict = await run(pending)
    expect(conflict).toMatchObject({
      status: 'conflict',
      failure: { code: 'PUBLICATION_CONTENT_CHANGED' },
    })
    await expect(schedules.retry(conflict.id, conflict.version, owner)).rejects.toMatchObject({
      code: 'INVALID_OPERATION',
    })
    expect(await live()).toBeNull()
    expect(await api.findById(key)).toMatchObject({ name: 'Unreviewed' })
  },
)

publication(
  'standalone withdrawal cannot acquire a second withdrawal through an edit',
  async ({ api, schedules, owner, review, run, live, key, draft }) => {
    const published = await api.publish({
      ...key,
      expectedVersion: draft.version,
      includeShared: true,
    })
    const pending = await schedules.create(await review('unpublish', published.version), owner)
    await expect(
      schedules.update(pending.id, { expectedVersion: pending.version, endsAt: future(10) }, owner),
    ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await schedules.get(pending.id)).toEqual(pending)
    expect(await run(pending)).toMatchObject({
      status: 'completed',
      result: { outcome: 'unpublished' },
    })
    expect(await live()).toBeNull()
  },
)

publication(
  'invalid planning inputs leave neither a scheduled action nor queued jobs',
  async ({ schedules, owner, review, sql }) => {
    const input = await review()
    for (const [changes, code] of [
      [{ locales: ['en', 'EN'] }, 'INVALID_LOCALIZATION'],
      [{ locales: ['pl'] }, 'INVALID_LOCALIZATION'],
      [{ expectedVersion: 0 }, 'CONCURRENCY_CONFLICT'],
      [{ expectedVersion: input.expectedVersion + 1 }, 'CONCURRENCY_CONFLICT'],
      [{ timeZone: 'Unknown/Zone' }, 'INVALID_OPERATION'],
      [{ startsAt: '2026-02-31T12:00:00.000Z' }, 'INVALID_OPERATION'],
      [{ endsAt: input.startsAt }, 'INVALID_OPERATION'],
      [{ impactTokens: [] }, 'INVALID_OPERATION'],
      [{ impactTokens: [{ locale, token: 'stale' }] }, 'IMPACT_CHANGED'],
    ])
      await expect(schedules.create({ ...input, ...changes }, owner)).rejects.toMatchObject({
        code,
      })
    expect((await schedules.list({ documentId: input.documentId })).results).toEqual([])
    expect(
      await sql`SELECT id FROM public.cms_job_execution WHERE job_name='cms.publication.execute'`,
    ).toEqual([])
  },
)

publication(
  'a later editorial publication survives the end of an older window',
  async ({ schedules, owner, review, run, api, key, live }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const active = await run(pending)
    expect(active.status).toBe('active')
    const current = await api.findById(key)
    const changed = await api.update({
      ...key,
      expectedVersion: current.version,
      data: { name: 'Replacement' },
    })
    await api.publish({ ...key, expectedVersion: changed.version, includeShared: true })
    expect(await run(active, 'end')).toMatchObject({
      status: 'conflict',
      failure: { code: 'PUBLICATION_INTENT_CHANGED' },
    })
    expect(await live()).toMatchObject({ name: 'Replacement' })
  },
)

publication(
  'a failed audit write rolls back publication and permits one reviewed management retry',
  async ({ schedules, owner, review, run, live, jobs, dashboard, sql, key }) => {
    const client = await dashboard()
    const pending = await schedules.create(await review(), owner)
    await sql`ALTER TABLE public.operation_logs ADD CONSTRAINT reject_publication CHECK (action <> 'content.publish') NOT VALID`
    let failed
    try {
      failed = await run(pending)
    } finally {
      await sql`ALTER TABLE public.operation_logs DROP CONSTRAINT reject_publication`
    }
    expect(await live()).toBeNull()
    expect(await jobs.get(pending.startExecutionId)).toMatchObject({ status: 'failed' })
    expect(failed).toMatchObject({ status: 'failed', lastPhase: 'publish' })
    const retry = (version) => client.retryPublicationSchedule(failed.id, version)
    await expect(retry(pending.version)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect(await schedules.get(pending.id)).toEqual(failed)
    const attempts = await Promise.allSettled([retry(failed.version), retry(failed.version)])
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const resumed = await schedules.get(pending.id)
    expect(resumed.status).toBe('publishing')
    expect(resumed.startExecutionId).not.toBe(pending.startExecutionId)
    expect(await jobs.processBatch()).toMatchObject({ claimed: 1, completed: 1 })
    expect(await schedules.get(pending.id)).toMatchObject({
      status: 'completed',
      lastExecutionId: resumed.startExecutionId,
    })
    expect(await live()).toMatchObject({ name: 'Reviewed' })
    expect(
      await sql`SELECT id FROM public.operation_logs WHERE action='content.publish' AND resource_id=${key.id}`,
    ).toHaveLength(1)
  },
)

publication(
  'a failed withdrawal leaves the live snapshot intact and retries only the end of the window',
  async ({ schedules, owner, review, run, live, jobs, dashboard, sql }) => {
    const client = await dashboard()
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const active = await run(pending)
    expect(active.status).toBe('active')
    await sql`ALTER TABLE public.operation_logs ADD CONSTRAINT reject_withdrawal CHECK (action <> 'content.unpublish') NOT VALID`
    let failed
    try {
      failed = await run(active, 'end')
    } finally {
      await sql`ALTER TABLE public.operation_logs DROP CONSTRAINT reject_withdrawal`
    }
    expect(failed).toMatchObject({ status: 'failed', lastPhase: 'unpublish' })
    expect(JSON.stringify(failed.failure)).not.toContain('reject_withdrawal')
    expect(await live()).toMatchObject({ name: 'Reviewed' })
    const retry = () => client.retryPublicationSchedule(failed.id, failed.version)
    await sql`ALTER TABLE public.cms_job_execution ADD CONSTRAINT reject_retry CHECK (job_name <> 'cms.publication.execute') NOT VALID`
    try {
      await expect(retry()).rejects.toMatchObject({ status: 500 })
    } finally {
      await sql`ALTER TABLE public.cms_job_execution DROP CONSTRAINT reject_retry`
    }
    expect(await schedules.get(failed.id)).toEqual(failed)
    const resumed = await retry()
    expect(resumed).toMatchObject({
      status: 'unpublishing',
      startExecutionId: pending.startExecutionId,
    })
    expect(resumed.endExecutionId).not.toBe(pending.endExecutionId)
    expect(await jobs.processBatch()).toMatchObject({ claimed: 1, completed: 1 })
    expect(await live()).toBeNull()
    expect(await schedules.get(failed.id)).toMatchObject({
      status: 'completed',
      result: { outcome: 'unpublished' },
    })
  },
)

const executions = (sql) =>
  sql`SELECT id, status, scheduled_at FROM public.cms_job_execution WHERE job_name='cms.publication.execute' ORDER BY id`

publication(
  'invalid edits preserve the reviewed window and both queued executions',
  async ({ schedules, owner, review, sql }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const before = await executions(sql)
    expect(before).toHaveLength(2)
    for (const change of [
      {},
      { startsAt: future(-1) },
      { endsAt: pending.startsAt },
      { startsAt: pending.endsAt },
      { startsAt: '' },
      { endsAt: '' },
    ]) {
      await expect(
        schedules.update(pending.id, { expectedVersion: pending.version, ...change }, owner),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(await schedules.get(pending.id)).toEqual(pending)
      expect(await executions(sql)).toEqual(before)
    }
  },
)

publication(
  'competing edits commit one replacement window and no orphan executions',
  async ({ schedules, owner, review, sql, jobs, run, live }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const edits = [12, 22].map((minutes) => ({
      startsAt: future(minutes),
      endsAt: future(minutes + 5),
    }))
    const results = await Promise.allSettled(
      edits.map((edit) =>
        schedules.update(pending.id, { expectedVersion: pending.version, ...edit }, owner),
      ),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected').reason.code).toBe(
      'CONCURRENCY_CONFLICT',
    )
    const current = await schedules.get(pending.id)
    expect(current).toMatchObject({
      ...edits[results.findIndex((result) => result.status === 'fulfilled')],
      generation: pending.generation + 1,
      version: pending.version + 1,
    })
    expect((await executions(sql)).map((row) => row.id).sort()).toEqual(
      [
        pending.startExecutionId,
        pending.endExecutionId,
        current.startExecutionId,
        current.endExecutionId,
      ].sort(),
    )
    for (const id of [pending.startExecutionId, pending.endExecutionId])
      expect((await jobs.get(id)).status).toBe('cancelled')
    const active = await run(current)
    expect(await live()).toMatchObject({ name: 'Reviewed' })
    expect((await run(active, 'end')).status).toBe('completed')
    expect(await live()).toBeNull()
  },
)

publication(
  'a rejected cancellation rolls back the replacement jobs and permits removing the end on retry',
  async ({ schedules, owner, review, sql, run, live }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const before = await executions(sql)
    const removeEnd = () =>
      schedules.update(pending.id, { expectedVersion: pending.version, endsAt: null }, owner)
    await sql`ALTER TABLE public.cms_job_execution ADD CONSTRAINT reject_cancel CHECK (status <> 'cancelled') NOT VALID`
    try {
      await expect(removeEnd()).rejects.toThrow()
    } finally {
      await sql`ALTER TABLE public.cms_job_execution DROP CONSTRAINT reject_cancel`
    }
    expect(await schedules.get(pending.id)).toEqual(pending)
    expect(await executions(sql)).toEqual(before)
    const saved = await removeEnd()
    expect(saved.endsAt).toBeUndefined()
    expect(saved.endExecutionId).toBeUndefined()
    expect(
      (await executions(sql)).filter((row) => row.status === 'queued').map((row) => row.id),
    ).toEqual([saved.startExecutionId])
    expect((await run(saved)).status).toBe('completed')
    expect(await live()).toMatchObject({ name: 'Reviewed' })
  },
)

publication(
  'removing the end after publication completes the schedule without withdrawing content',
  async ({ schedules, owner, review, run, live, jobs }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const active = await run(pending)
    expect(active.status).toBe('active')
    const before = await live()
    const saved = await schedules.update(
      active.id,
      { expectedVersion: active.version, endsAt: null },
      owner,
    )
    expect(saved.status).toBe('completed')
    expect(saved.endsAt).toBeUndefined()
    expect(saved.endExecutionId).toBeUndefined()
    expect(saved.endImpactTokens).toBeUndefined()
    expect((await jobs.get(active.endExecutionId)).status).toBe('cancelled')
    expect((await schedules.list({ documentId: active.documentId, status: 'active' })).results).toEqual([])
    expect(await live()).toEqual(before)
  },
)

publication(
  'progress follows publication deadlines through retry backoff and verified public recovery',
  async ({ schedules, owner, review, jobs, services, authentication, key, sql }) => {
    const pending = await schedules.create({ ...(await review()), endsAt: future(10) }, owner)
    const http = createContentHTTPAPI(services, authentication, (actor, source, work) =>
      services.execution.run({ context: { source } }, () => work(actor)))
    const read = async () => {
      const response = await http.request('/api/content/v1/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operation: 'findById', ...key, select: { name: true } }),
      })
      expect(response.status).toBe(200)
      return response.json()
    }
    const progress = async () => (await services.diagnostics()).checks.find(check => check.capability === 'publication.progress')
    expect(await read()).toBeNull()
    await sql`UPDATE public.cms_publication_schedule SET starts_at=now()-interval '1 hour' WHERE id=${pending.id}::uuid`
    const process = async execution => {
      await sql`UPDATE public.cms_job_execution SET scheduled_at=now()+interval '10 minutes' WHERE id=${execution}::uuid`
      const before = await jobs.get(execution)
      for (let probe = 0; probe < 2; probe++) {
        expect(await progress()).toMatchObject({ status: 'degraded', code: 'PUBLICATION_OVERDUE' })
      }
      expect(await jobs.get(execution)).toEqual(before)
      await sql`UPDATE public.cms_job_execution SET scheduled_at=now()-interval '1 minute' WHERE id=${execution}::uuid`
      await jobs.processBatch({ limit: 10 })
      expect(await progress()).toMatchObject({ status: 'healthy', code: 'PUBLICATION_ON_TIME' })
    }
    await process(pending.startExecutionId)
    expect(await read()).toEqual({ name: 'Reviewed' })
    const active = await schedules.get(pending.id)
    expect(active.status).toBe('active')
    await sql`UPDATE public.cms_publication_schedule SET ends_at=now()-interval '20 minutes' WHERE id=${pending.id}::uuid`
    await process(active.endExecutionId)
    expect((await schedules.get(pending.id)).status).toBe('completed')
    expect(await read()).toBeNull()
  },
)
