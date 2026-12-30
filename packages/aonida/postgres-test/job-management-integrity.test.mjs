import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'

function exercise(name, work) {
  test(
    name,
    async () => {
      const runs = []
      const report = Job({
        name: 'reports.publish',
        input: z.object({ label: z.string() }),
        dashboard: { input: true },
        maxAttempts: 1,
        async run({ input }) {
          runs.push(input.label)
          if (runs.length === 1) throw new Error('temporary failure')
          return { done: true }
        },
      })
      const hidden = Job({
        name: 'reports.internal',
        input: z.object({ label: z.string() }),
        manualRetry: false,
        maxAttempts: 1,
        async run() {
          throw new Error('internal failure')
        },
      })
      await scenario(
        async ({ services: { jobs }, sql, request, dashboard }) => {
          const schedule = async (name = report.name) =>
            jobs.createSchedule({ name, input: { label: 'confidential' }, everyMs: 60000 })
          const rows = () =>
            sql`SELECT id, input, active, every_ms, cron_expression, time_zone, next_run_at, overlap FROM public.cms_job_schedule ORDER BY id`
          await work({
            jobs,
            request,
            client: await dashboard(),
            sql,
            report,
            hidden,
            runs,
            schedule,
            rows,
          })
        },
        [{ name: 'reports', jobs: [report, hidden] }],
        undefined, undefined, undefined, { apiPath: '/backoffice/api' },
      )
    },
    60000,
  )
}

exercise(
  'private schedules expose timing but keep their input out of admin reads and edits',
  async ({ hidden, schedule, rows, request }) => {
    const { id } = await schedule(hidden.name)
    const before = await rows()
    expect(JSON.stringify(await request('schedules'))).not.toContain('confidential')
    await request('schedules/' + id, 'PUT', { input: { label: 'replacement' }, everyMs: 3000 }, 403)
    expect(await rows()).toEqual(before)
    expect(await request('schedules/' + id, 'PUT', { overlap: 'allow' })).toMatchObject({
      changed: true,
    })
    expect(await rows()).toEqual([{ ...before[0], overlap: 'allow' }])
  },
)

exercise(
  'invalid recurrence and payload edits reject the entire patch without changing the next execution',
  async ({ schedule, rows, request }) => {
    const { id } = await schedule()
    const before = await rows()
    for (const patch of [
      { everyMs: 999 },
      { everyMs: 1000, cron: '* * * * *' },
      { cron: 'bad' },
      { timeZone: 'Unknown/Zone' },
      { input: { label: false } },
      { overlap: 'later' },
    ]) {
      await request('schedules/' + id, 'PUT', patch, 400)
      expect(await rows()).toEqual(before)
    }
  },
)

exercise(
  'changing recurrence replaces only the intended schedule and keeps it paused',
  async ({ schedule, rows, request, jobs }) => {
    const { id } = await schedule()
    await jobs.setScheduleActive(id, false)
    const path = 'schedules/' + id
    await request(path, 'PUT', {
      cron: '0 9 * * 1',
      timeZone: 'Europe/Warsaw',
      input: { label: 'updated' },
    })
    expect(await rows()).toMatchObject([
      {
        id,
        active: false,
        input: { label: 'updated' },
        every_ms: null,
        cron_expression: '0 9 * * 1',
        time_zone: 'Europe/Warsaw',
      },
    ])
    await request(path, 'PUT', { everyMs: 1000 })
    expect(await jobs.listSchedules()).toMatchObject([
      {
        id,
        active: false,
        timeZone: 'Europe/Warsaw',
        recurrence: { kind: 'interval', everyMs: 1000 },
      },
    ])
    expect(await rows()).toMatchObject([{ input: { label: 'updated' }, cron_expression: null }])
    expect(await request(path, 'DELETE')).toMatchObject({ changed: true })
    expect(await request(path, 'DELETE')).toMatchObject({ changed: false })
    expect(await rows()).toEqual([])
  },
)

exercise(
  'two operators retry one failure only once and retain the original input and attempt history',
  async ({ client, jobs, report, runs, sql }) => {
    const { id } = await jobs.enqueue(report.name, { label: 'original' })
    await jobs.processBatch()
    const results = await Promise.allSettled([client.retryJob(id), jobs.retry(id)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected').reason.code).toBe(
      'INVALID_OPERATION',
    )
    expect(
      await sql`SELECT status,attempts,attempts_in_budget,input FROM public.cms_job_execution WHERE id=${id}`,
    ).toEqual([
      { status: 'queued', attempts: 1, attempts_in_budget: 0, input: { label: 'original' } },
    ])
    await jobs.processBatch()
    expect(runs).toEqual(['original', 'original'])
    const job = await client.getJob(id)
    expect(job).toMatchObject({ status: 'succeeded', attempts: 2, retryAvailable: false })
    expect(job.attemptHistory.map((item) => item.status)).toEqual(['failed', 'succeeded'])
    expect(await client.cancelJob(id)).toMatchObject({ changed: false })
  },
)

exercise(
  'a non-retryable failed job never returns to the queue through Management or Local API',
  async ({ request, jobs, hidden, sql }) => {
    const { id } = await jobs.enqueue(hidden.name, { label: 'confidential' })
    await jobs.processBatch()
    const state = () => sql`SELECT * FROM public.cms_job_execution WHERE id=${id}`
    const before = await state()
    expect(before).toMatchObject([{ status: 'failed', attempts: 1 }])
    expect(JSON.stringify(await request('jobs/' + id))).not.toContain('confidential')
    await request('jobs/' + id + '/retry', 'POST', {}, 400)
    await expect(jobs.retry(id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await state()).toEqual(before)
  },
)

exercise(
  'invalid calendar expressions and unknown zones are validation errors on create and update',
  async ({ schedule, rows, request, report }) => {
    const { id } = await schedule()
    const before = await rows()
    for (const options of [
      { cron: 'not a recurrence' },
      { everyMs: 1000, timeZone: 'Unknown/Zone' },
      { cron: '   ' },
    ]) {
      for (const [path, method, body] of [
        ['schedules', 'POST', { name: report.name, input: { label: 'private' }, ...options }],
        ['schedules/' + id, 'PUT', options],
      ]) {
        const result = await request(path, method, body, 400)
        expect(result.error.code).toBe('VALIDATION_FAILED')
        expect(JSON.stringify(result)).not.toContain('private')
        expect(await rows()).toEqual(before)
      }
    }
  },
)

test('a superadmin retry of a delegated job keeps the initiating user authority', async () => {
  let initiatingUser
  let authorized = true
  const checkedActors = []
  let handlerCalls = 0
  const report = Job({
    name: 'reports.delegatedManualRetry',
    input: z.strictObject({}),
    maxAttempts: 1,
    manualRetry: true,
    async authorize({ actor }) {
      checkedActors.push(actor.id)
      return actor.id === initiatingUser && authorized
    },
    async run() {
      handlerCalls++
      throw new Error('controlled first attempt failure')
    },
  })
  await scenario(async ({ services, request, anonymous, password, deliveries, dashboard }) => {
    const { role } = await request('access/roles', 'POST', {
      name: 'Delegated job caller',
      permissions: [],
    }, 201)
    const email = 'delegated-job@example.test'
    await request('access/invitations', 'POST', {
      email, roleIds: [role.id], expiresInDays: 1,
    }, 201)
    await anonymous('/api/invitations/accept', 'POST', {
      token: deliveries.at(-1).token,
      password,
      firstName: 'Delegated',
      lastName: 'Caller',
    }, 201)
    const [user] = await services.accessManagement.lookupActiveUsers({ query: email, limit: 1 })
    expect(user).toBeTruthy()
    initiatingUser = user.id
    const job = await services.jobs.enqueue(report.name, {}, {
      actor: { type: 'user', id: user.id },
    })
    expect(await services.jobs.processBatch()).toMatchObject({ failed: 1 })
    expect(await services.jobs.get(job.id)).toMatchObject({
      actor: { type: 'user', id: user.id },
      status: 'failed',
      attempts: 1,
      retryAvailable: true,
    })

    authorized = false
    const operator = await dashboard()
    expect(await operator.retryJob(job.id)).toMatchObject({ changed: true })
    expect(await services.jobs.processBatch()).toMatchObject({ failed: 1, completed: 0 })
    expect(await services.jobs.get(job.id)).toMatchObject({
      actor: { type: 'user', id: user.id },
      status: 'failed',
      attempts: 2,
      retryAvailable: true,
      error: { code: 'INVALID_OPERATION' },
    })
    expect(checkedActors).toEqual([user.id, user.id])
    expect(handlerCalls).toBe(1)
    expect(await services.jobs.processBatch()).toMatchObject({ claimed: 0 })
  }, [{ name: 'reports', jobs: [report] }])
}, 60000)

test('retry and cancellation recheck a revoked grant on the native path', async () => {
  const report = Job({
    name: 'reports.revoked',
    input: z.object({}),
    maxAttempts: 1,
    async run() { throw new Error('controlled failure') },
  })
  await scenario(async ({ services, sql, owner, dashboard }) => {
    const { jobs, execution } = services
    const failed = await jobs.enqueue(report.name, {})
    await jobs.processBatch()
    const queued = await jobs.enqueue(report.name, {})
    const client = await dashboard()
    expect(await client.getJob(failed.id)).toMatchObject({ retryAvailable: true })
    const actor = { type: 'user', id: 'user:' + owner.id, superAdmin: true }
    await sql`DELETE FROM cms_administrators WHERE user_id = ${owner.id}`
    await execution.run({ actor, context: { source: 'studio' } }, async () => {
      await expect(jobs.retry(failed.id)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(jobs.cancel(queued.id)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    })
    await expect(client.retryJob(failed.id)).rejects.toThrow()
    expect(await jobs.get(failed.id)).toMatchObject({ status: 'failed', attempts: 1 })
    expect(await jobs.get(queued.id)).toMatchObject({ status: 'queued', attempts: 0 })
  }, [{ name: 'reports', jobs: [report] }])
}, 60000)

exercise('Jobs validate identifiers, filters and actions under the configured prefix', async ({ jobs, report, client, request }) => {
  const item = await jobs.enqueue(report.name, { label: 'confidential' }, { priority: 4 })
  const page = await client.listJobs({ status: 'queued', pagination: { page: 1, limit: 1, total: true } })
  expect(page).toMatchObject({ contractVersion: 1, pagination: { total: { items: 1, pages: 1 } }, results: [{ id: item.id, priority: 4 }] })
  expect(JSON.stringify(page)).not.toContain('confidential')
  await request('jobs?status=unknown', 'GET', undefined, 400)
  await request('jobs?extra=value', 'GET', undefined, 400)
  await request('jobs/invalid', 'GET', undefined, 400)
  await request('jobs/' + crypto.randomUUID(), 'GET', undefined, 404)
  await request('jobs/' + item.id + '/cancel', 'POST', { extra: true }, 400)
  expect(await client.cancelJob(item.id)).toMatchObject({ changed: true, job: { id: item.id, status: 'cancelled' } })
  expect(await client.cancelJob(item.id)).toMatchObject({ changed: false, job: { id: item.id, status: 'cancelled' } })
  expect(await client.getJob(item.id)).toMatchObject({ attempts: 0, status: 'cancelled' })
})
