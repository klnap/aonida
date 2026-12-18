import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { defineJob } from '../../modules/jobs/jobs.js'
import { z } from 'zod'

function exercise(name, work) {
  test(
    name,
    async () => {
      const runs = []
      const report = defineJob({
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
      const hidden = defineJob({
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
            sql`SELECT id, input, active, every_ms, cron_expression, time_zone, next_run_at, overlap FROM aonida_jobs.cms_job_schedule ORDER BY id`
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
      await sql`SELECT status,attempts,attempts_in_budget,input FROM aonida_jobs.cms_job_execution WHERE id=${id}`,
    ).toEqual([
      { status: 'queued', attempts: 1, attempts_in_budget: 0, input: { label: 'original' } },
    ])
    await jobs.processBatch()
    expect(runs).toEqual(['original', 'original'])
    const job = await client.getJob(id)
    expect(job).toMatchObject({ status: 'succeeded', attempts: 2, retryAvailable: false })
    expect(job.attemptHistory.map((item) => item.status).sort()).toEqual(['retrying', 'succeeded'])
    expect(await client.cancelJob(id)).toMatchObject({ changed: false })
  },
)

exercise(
  'a non-retryable failed job never returns to the queue through Management or Local API',
  async ({ request, jobs, hidden, sql }) => {
    const { id } = await jobs.enqueue(hidden.name, { label: 'confidential' })
    await jobs.processBatch()
    const state = () => sql`SELECT * FROM aonida_jobs.cms_job_execution WHERE id=${id}`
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
