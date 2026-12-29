import { expect, test } from 'vite-plus/test'
import { memoryCache } from '../src/providers/cache/memory.js'
import { scenario } from './testing/management.mjs'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'

test('operators can retry a failed job but cannot supply input to private schedules', async () => {
  let runs = 0
  const job = Job({
    name: 'reports.publish',
    input: z.object({ label: z.string() }),
    dashboard: { input: true },
    maxAttempts: 1,
    async run({ input }) {
      if (++runs === 1) throw new Error('Temporary error')
      return { label: input.label }
    },
  })
  const hidden = Job({
    name: 'reports.internal',
    input: z.object({}),
    async run() {
      return null
    },
  })
  await scenario(
    async ({ dashboard, services, request }) => {
      const client = await dashboard()
      const { jobs } = services
      const item = await jobs.enqueue(job.name, { label: 'Weekly' })
      await jobs.processBatch()
      expect(await client.getJob(item.id)).toMatchObject({ status: 'failed', retryAvailable: true })
      expect((await client.listJobs({ status: 'failed' })).results).toMatchObject([{ id: item.id }])
      expect((await client.retryJob(item.id)).changed).toBe(true)
      await jobs.processBatch()
      expect(await client.getJob(item.id)).toMatchObject({
        status: 'succeeded',
        result: { label: 'Weekly' },
      })
      await expect(client.retryJob(item.id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const later = await jobs.schedule(
        job.name,
        { label: 'Later' },
        new Date(Date.now() + 3600000),
      )
      expect(await client.cancelJob(later.id)).toMatchObject({
        changed: true,
        job: { status: 'cancelled' },
      })
      expect(runs).toBe(2)
      for (const query of ['limit=101', 'before=broken', 'status=unknown'])
        await request('jobs?' + query, 'GET', undefined, 400)
      await expect(
        client.createJobSchedule({ name: hidden.name, input: {}, everyMs: 60000 }),
      ).rejects.toMatchObject({ status: 403 })
      expect(await client.listSchedules()).toEqual([])
      const schedule = await client.createJobSchedule({
        name: job.name,
        input: { label: 'Schedule' },
        everyMs: 60000,
      })
      await client.setJobScheduleActive(schedule.id, false)
      await client.updateJobSchedule(schedule.id, { everyMs: 120000 })
      expect(await client.listSchedules()).toMatchObject([
        { id: schedule.id, active: false, recurrence: { kind: 'interval', everyMs: 120000 } },
      ])
      expect(await client.cancelJobSchedule(schedule.id)).toBe(true)
      expect(await jobs.listSchedules()).toEqual([])
    },
    [{ name: 'reports', jobs: [job, hidden] }],
  )
}, 60000)

test('Outbox retry affects only the selected failed target and cannot replay accepted delivery', async () => {
  let retry = false
  const deliveries = []
  const delivery = {
    outbox: {
      source: 'https://cms.test/',
      targets: ['site', 'search'],
      dispatcher: {
        async dispatch({ targets }) {
          deliveries.push(...targets)
          return {
            status: retry ? 'accepted' : 'failed',
            results: targets.map((target) =>
              target === 'site' || retry
                ? { target, status: 'accepted' }
                : {
                    target,
                    status: 'failed',
                    retryable: false,
                    error: { code: 'INVALID_PAYLOAD', message: 'Rejected' },
                  },
            ),
          }
        },
      },
    },
  }
  await scenario(
    async ({ request, services }) => {
      const eventId = crypto.randomUUID()
      const event = {
        id: eventId,
        type: 'content.changed',
        source: 'https://cms.test/',
        time: new Date().toISOString(),
        specversion: '1.0',
        data: {},
      }
      await expect(
        services.database.transaction(async (tx) => {
          await tx.outbox.append([event])
          throw new Error('Abort the change')
        }),
      ).rejects.toThrow()
      expect((await request('outbox')).outbox.pending.count).toBe(0)
      await services.database.transaction((tx) => tx.outbox.append([event]))
      const outbox = services.database.outbox
      const status = async () => (await request('outbox')).outbox
      expect(await status()).toMatchObject({ pending: { count: 2, capped: false } })
      await outbox.process({ limit: 10 })
      expect(await status()).toMatchObject({ accepted: { count: 1 }, rejected: { count: 1 } })
      const failures = () => request('outbox/failures?page=1&limit=5')
      expect((await failures()).failures).toMatchObject([
        { eventId, target: 'search', status: 'rejected' },
      ])
      await request('outbox/failures?limit=51', 'GET', undefined, 400)
      await request('outbox/retry', 'POST', { eventId, target: 'site' }, 409)
      await request('outbox/retry', 'POST', { eventId: crypto.randomUUID(), target: 'search' }, 404)
      expect(await request('outbox/retry', 'POST', { eventId, target: 'search' })).toMatchObject({
        retried: true,
        eventId,
        target: 'search',
      })
      retry = true
      expect(await outbox.process({ limit: 10 })).toMatchObject({ accepted: 1 })
      expect((await failures()).failures).toEqual([])
      expect(await status()).toMatchObject({
        accepted: { count: 2 },
        rejected: { count: 0 },
        oldestDueSeconds: null,
      })
      expect(deliveries.sort()).toEqual(['search', 'search', 'site'])
    },
    [],
    delivery,
  )
}, 60000)

test(
  'scheduled publication keeps reviewed targets unchanged on stale edits and cancellation',
  () =>
    scenario(async ({ dashboard, services }) => {
      const client = await dashboard(),
        model = 'categories',
        locale = 'en'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'Report', identifier: 'report', slug: 'report' },
      })
      const id = document.id
      const impact = await client.previewImpact({
        model,
        id,
        operation: 'publish',
        locale,
        includeShared: true,
      })
      const future = (days) => new Date(Date.now() + days * 86400000).toISOString()
      const input = {
        action: 'publish',
        locales: [locale],
        startsAt: future(1),
        timeZone: 'UTC',
        expectedVersion: document.version,
        includeShared: true,
        impactTokens: [{ locale, token: impact.token }],
      }
      const schedule = await client.createPublicationSchedule(model, id, input)
      const change = { expectedVersion: schedule.version, startsAt: future(2) }
      const updated = await client.updatePublicationSchedule(schedule.id, change)
      await expect(client.updatePublicationSchedule(schedule.id, change)).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
      })
      expect(await client.getPublicationSchedule(schedule.id)).toMatchObject({
        startsAt: change.startsAt,
      })
      expect((await client.listPublicationSchedules({ model, documentId: id })).results).toMatchObject([
        { id: schedule.id },
      ])
      expect((await client.cancelPublicationSchedule(schedule.id, updated.version)).status).toBe(
        'cancelled',
      )
      expect(await services.api.findById({ model, id, locale, stage: 'published' })).toBeNull()
    }),
  60000,
)
test(
  'release review guards stale revisions and scheduling never publishes until execution',
  () =>
    scenario(async ({ dashboard, services }) => {
      const client = await dashboard(),
        model = 'categories',
        locale = 'en'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'Economy', identifier: 'economy', slug: 'economy' },
      })
      const read = () =>
        services.api.findById({ model, id: document.id, locale, stage: 'published' })
      const entries = [
        {
          model,
          documentId: document.id,
          operation: 'publish',
          locales: [locale],
          expectedVersion: document.version,
          includeShared: true,
        },
      ]
      const draft = await client.createContentRelease({ name: 'Morning', entries })
      const updated = await client.updateContentRelease(draft.id, {
        expectedVersion: draft.version,
        name: 'Evening',
        entries,
      })
      await expect(client.publishContentRelease(draft.id, draft.version)).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
        status: 409,
      })
      const releaseReview = await client.reviewContentRelease(draft.id, updated.version)
      expect(releaseReview.review.ready).toBe(true)
      expect(releaseReview.review.findings).toEqual([])
      const at = new Date(Date.now() + 86400000).toISOString()
      const scheduled = await client.scheduleContentRelease(draft.id, updated.version, at, 'UTC')
      expect(scheduled.status).toBe('scheduled')
      expect(await read()).toBeNull()
      expect((await client.listContentReleases({ status: 'scheduled' })).results).toMatchObject([
        { id: draft.id },
      ])
      const later = new Date(Date.now() + 172800000).toISOString()
      await expect(client.archiveContentRelease(draft.id, scheduled.version)).rejects.toMatchObject(
        { status: 400 },
      )
      for (const [time, zone] of [
        [later, 'Invalid/Zone'],
        [new Date(0).toISOString(), 'UTC'],
      ])
        await expect(
          client.scheduleContentRelease(draft.id, scheduled.version, time, zone, true),
        ).rejects.toMatchObject({ status: 400 })
      expect(await client.getContentRelease(draft.id)).toMatchObject({
        scheduledAt: at,
        version: scheduled.version,
      })
      const moved = await client.scheduleContentRelease(
        draft.id,
        scheduled.version,
        later,
        'UTC',
        true,
      )
      await expect(client.cancelContentRelease(draft.id, scheduled.version)).rejects.toMatchObject({
        status: 409,
      })
      expect(await client.getContentRelease(draft.id)).toMatchObject({
        scheduledAt: later,
        version: moved.version,
        status: 'scheduled',
      })
      const cancelled = await client.cancelContentRelease(draft.id, moved.version)
      expect(await read()).toBeNull()
      expect((await client.getContentRelease(draft.id)).version).toBe(cancelled.version)
      const archived = await client.archiveContentRelease(draft.id, cancelled.version)
      expect(await client.getContentRelease(draft.id)).toMatchObject({
        status: 'archived',
        version: archived.version,
      })
      await expect(client.publishContentRelease(draft.id, archived.version)).rejects.toMatchObject({
        status: 400,
      })
      expect(await read()).toBeNull()
      const next = await client.createContentRelease({ name: 'Immediate', entries })
      const completed = await client.publishContentRelease(next.id, next.version)
      expect(completed.status).toBe('completed')
      await expect(
        client.publishContentRelease(completed.id, completed.version),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION', status: 400 })
      expect((await read()).name).toBe('Economy')
    }),
  60000,
)

test(
  'a document change after release review returns a conflict without publishing stale data',
  () =>
    scenario(async ({ dashboard, services }) => {
      const client = await dashboard(),
        model = 'categories',
        locale = 'en'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'First', identifier: 'first', slug: 'first' },
      })
      const id = document.id
      const draft = await client.createContentRelease({
        name: 'Morning',
        entries: [
          {
            model,
            documentId: id,
            operation: 'publish',
            locales: [locale],
            expectedVersion: document.version,
            includeShared: true,
          },
        ],
      })
      expect((await client.reviewContentRelease(draft.id, draft.version)).review.ready).toBe(true)
      await client.updateDocument(model, id, {
        locale,
        scope: 'localized',
        expectedVersion: document.version,
        data: { name: 'Newer' },
      })
      await expect(client.publishContentRelease(draft.id, draft.version)).rejects.toMatchObject({
        status: 409,
        code: 'CONCURRENCY_CONFLICT',
      })
      expect(await services.api.findById({ model, id, locale, stage: 'published' })).toBeNull()
      expect((await client.getDocument(model, id, locale)).document.name).toBe('Newer')
      expect((await client.getContentRelease(draft.id)).status).toBe('conflict')
    }),
  60000,
)

test(
  'retry after a storage failure publishes exactly once and a later withdrawal leaves the draft intact',
  () =>
    scenario(async ({ dashboard, services, sql }) => {
      const client = await dashboard()
      const model = 'categories',
        locale = 'en'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'Business', identifier: 'business', slug: 'business' },
      })
      const target = { model, locale, id: document.id }
      const live = () => services.api.findById({ ...target, stage: 'published' })
      const entry = {
        model,
        documentId: document.id,
        locales: [locale],
        expectedVersion: document.version,
      }
      const release = await client.createContentRelease({
        name: 'Business news',
        entries: [{ ...entry, operation: 'publish', includeShared: true }],
      })
      // Reject only the localized snapshot, after the shared write in the same transaction.
      await sql`ALTER TABLE categories_locales ADD CONSTRAINT publication_outage CHECK (false) NOT VALID`
      await expect(client.publishContentRelease(release.id, release.version)).rejects.toMatchObject(
        { status: 500 },
      )
      expect(await sql`SELECT id FROM categories WHERE published_at IS NOT NULL`).toHaveLength(0)
      expect(await live()).toBeNull()
      const failed = await client.getContentRelease(release.id)
      expect(failed.status).toBe('failed')
      await sql`ALTER TABLE categories_locales DROP CONSTRAINT publication_outage`
      await expect(client.retryContentRelease(release.id, release.version)).rejects.toMatchObject({
        status: 409,
      })
      expect(await live()).toBeNull()
      const done = await client.retryContentRelease(release.id, failed.version)
      expect(done.status).toBe('completed')
      expect(done.history.map((item) => item.status)).toEqual(['failed', 'succeeded'])
      expect((await live()).name).toBe('Business')
      await expect(client.retryContentRelease(release.id, done.version)).rejects.toMatchObject({
        status: 409,
      })
      expect((await client.archiveContentRelease(done.id, done.version)).status).toBe('archived')
      const { document: current } = await client.getDocument(model, document.id, locale)
      const withdrawal = await client.createContentRelease({
        name: 'Withdraw business news',
        entries: [
          {
            ...entry,
            operation: 'unpublish',
            includeShared: false,
            expectedVersion: current.version,
          },
        ],
      })
      await expect(
        client.archiveContentRelease(withdrawal.id, withdrawal.version),
      ).rejects.toMatchObject({ status: 400 })
      expect((await client.publishContentRelease(withdrawal.id, withdrawal.version)).status).toBe(
        'completed',
      )
      expect(await live()).toBeNull()
      expect((await client.getDocument(model, document.id, locale)).document.name).toBe('Business')
    }),
  60000,
)

test(
  'protected diagnostics expose read-only operational state without connection or account details',
  () =>
    scenario(async ({ anonymous, request, url, owner, password }) => {
      for (const path of ['project', 'diagnostics', 'outbox'])
        await anonymous(path, 'GET', undefined, 401)
      const project = await request('project')
      const locales = await request('locales')
      expect(project.project).toMatchObject({
        defaultLocale: locales.defaultLocale,
        locales: locales.locales,
      })
      const { components } = await request('diagnostics')
      expect(components.authentication).toMatchObject({
        schema: 'available',
        administrator: 'provisioned',
      })
      expect(
        components.checks
          .filter((check) => check.capability === 'authentication')
          .map((check) => check.status),
      ).toEqual(['healthy'])
      const serialized = JSON.stringify({ project, components })
      for (const secret of [url, password, owner.id, 'owner@example.test'])
        expect(serialized).not.toContain(secret)
      expect(await request('project')).toEqual(project)
    }),
  60000,
)

test('cache counters respect protected Management v1 closed diagnostics', () =>
  scenario(async ({ anonymous, request }) => {
    await anonymous('diagnostics', 'GET', undefined, 401)
    const { components } = await request('diagnostics')
    expect(components).not.toHaveProperty('cache')
    const check = components.checks.find(item => item.capability === 'content-cache')
    expect(check).toMatchObject({ status: 'unknown', message: expect.stringContaining('hits=0') })
    expect(check.message).toContain('validations=0')
  }, [], undefined, undefined, { cache: memoryCache() }), 60000)
