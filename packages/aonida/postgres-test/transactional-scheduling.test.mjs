import { expect, test } from 'vite-plus/test'
import { createAppServices } from 'aonida/internal'
import { migrate, postgres } from 'aonida/database/postgres'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('after-create enqueue shares document rollback and commits one normalized job per idempotency key', async () => {
  await withDatabase(async (url) => {
    await migrate({ url, folder: playgroundMigrations })
    const received = []
    const admissions = []
    const job = Job({
      name: 'index.category',
      input: z.object({ label: z.string().trim() }),
      async run({ input }) {
        received.push(input)
        return { indexed: true }
      },
    })
    const hook = {
      model: 'categories',
      async afterCreate({ id, data, jobs }) {
        const options = { idempotencyKey: id }
        const input = { label: ' ' + data.name + ' ' }
        const first = await jobs.enqueue(job.name, input, options)
        expect(first.actor).toEqual({ type: 'system' })
        expect((await jobs.enqueue(job.name, input, options)).id).toBe(first.id)
        if (data.name === 'Rejected') throw new Error('Editorial hook rejected')
        if (data.name === 'Invalid') await jobs.enqueue(job.name, input, { runAt: new Date(NaN) })
        if (data.name === 'Empty') await jobs.enqueue(job.name, input, { idempotencyKey: '' })
        if (data.name === 'Unknown') await jobs.enqueue('index.unknown', input)
      },
    }
    const runtime = await createAppServices({
      logger(entry) {
        if (entry.component === 'jobs' && entry.event === 'enqueued') admissions.push(entry)
      },
      models: [
        {
          id: 'categories',
          lifecycle: { drafts: true, revisions: true },
          localization: 'field',
          fields: [
            { name: 'name', type: 'text', localized: true },
            { name: 'identifier', type: 'text', localized: false },
          ],
        },
      ],
      modules: [{ name: 'indexing', jobs: [job], hooks: [hook] }],
      database: postgres({ url, maxConnections: 4 }),
    })
    try {
      const create = (name) =>
        runtime.api.create({
          model: 'categories',
          locale: 'en',
          data: { name, identifier: name.toLowerCase() },
        })
      for (const [name, error] of [
        ['Rejected', /Editorial hook/],
        ['Invalid', /valid Date/],
        ['Empty', /idempotency/i],
        ['Unknown', /not registered/],
      ]) {
        await expect(create(name)).rejects.toThrow(error)
        expect((await runtime.jobs.list()).results).toEqual([])
        expect((await runtime.api.find({ pagination: { total: true }, model: 'categories', locale: 'en' })).pagination.total.items).toBe(0)
      }
      expect(admissions).toEqual([])
      await create('Business')
      const [stored] = (await runtime.jobs.list()).results
      expect(admissions).toMatchObject([{ executionId: stored.id }])
      expect(JSON.stringify(admissions)).not.toContain('Business')
      expect((await runtime.jobs.list()).results).toMatchObject([{ name: job.name, status: 'queued' }])
      expect(await runtime.jobs.processBatch()).toMatchObject({ claimed: 1, completed: 1 })
      expect(received).toEqual([{ label: 'Business' }])
    } finally {
      await runtime.close()
    }
  })
}, 60000)

test('paused schedules preserve their next occurrence on payload edits and reject invalid changes atomically', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const job = Job({
      name: 'reports.daily',
      input: z.object({ account: z.string().trim() }),
      async run() {
        return null
      },
    })
    const runtime = await createAppServices({
      models: [],
      modules: [{ name: 'reports', jobs: [job] }],
      database: postgres({ url, maxConnections: 4 }),
    })
    try {
      const { jobs } = runtime
      const { id, nextRunAt } = await jobs.createSchedule({
        name: job.name,
        input: { account: 'One' },
        everyMs: 60000,
      })
      const current = async () => (await jobs.listSchedules()).find((record) => record.id === id)
      expect(await jobs.setScheduleActive(id, false)).toBe(true)
      expect(await jobs.updateSchedule(id, { input: { account: ' Two ' } })).toBe(true)
      expect(await current()).toMatchObject({
        active: false,
        nextRunAt,
        recurrence: { kind: 'interval', everyMs: 60000 },
      })
      for (const patch of [
        { everyMs: 1 },
        { cron: 'not valid' },
        { timeZone: 'Unknown/Zone' },
        { input: { account: 2 } },
      ])
        await expect(jobs.updateSchedule(id, patch)).rejects.toThrow()
      const [row] =
        await sql`SELECT input,active,every_ms FROM public.cms_job_schedule WHERE id=${id}`
      expect(row.input).toEqual({ account: 'Two' })
      expect(Number(row.every_ms)).toBe(60000)
      expect(row.active).toBe(false)
      await jobs.updateSchedule(id, { cron: '0 9 * * *', timeZone: 'UTC' })
      const calendar = await current()
      expect(calendar.recurrence).toMatchObject({ kind: 'calendar', cron: '0 9 * * *' })
      expect(new Date(calendar.nextRunAt).getUTCHours()).toBe(9)
      await jobs.updateSchedule(id, { timeZone: 'Asia/Tokyo' })
      expect(new Date((await current()).nextRunAt).getUTCHours()).toBe(0)
      expect(await jobs.setScheduleActive(id, true)).toBe(true)
      expect((await current()).active).toBe(true)
      expect(await jobs.cancelSchedule(id)).toBe(true)
      expect(await jobs.updateSchedule(id, { everyMs: 2000 })).toBe(false)
      expect(await current()).toBeUndefined()
    } finally {
      await runtime.close()
    }
  })
}, 60000)
