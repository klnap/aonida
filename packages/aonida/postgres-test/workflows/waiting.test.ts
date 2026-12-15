import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { expect, test } from 'vite-plus/test'
import type { Steps } from './contracts.js'
import { defineEvent, defineJob, type App } from 'aonida'
import { migrate } from 'aonida/database/postgres'
import { z } from 'zod'
import { createAppHost } from '../../dist/packages/aonida/src/application/instance.js'
import { playgroundMigrations, withDatabase } from '../../../../tooling/testing/postgres/support.js'

test('returns survive early Outbox delivery, restart, duplicate, cancellation and timer races', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    // A correlation key identifies exactly one wait in this fixture. A production inbox
    // also needs tenant, event, consumer, generation and retention boundaries.
    await sql.unsafe(`
      CREATE TABLE probe_wait (id text PRIMARY KEY, state text NOT NULL, event uuid UNIQUE);
      CREATE TABLE probe_start (id text PRIMARY KEY, cause text NOT NULL);
      CREATE FUNCTION probe_arm() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.job_name='returns.timer' THEN
          INSERT INTO probe_wait VALUES (NEW.input->>'id', 'waiting', NULL)
          ON CONFLICT (id) DO UPDATE SET state='received' WHERE probe_wait.state='early';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER probe_arm AFTER INSERT ON aonida_jobs.cms_job_execution
        FOR EACH ROW EXECUTE FUNCTION probe_arm();`)
    const received = defineEvent({ name: 'returns.received', durable: true, schema: z.object({ id: z.string() }) })
    const requested = defineEvent({ name: 'returns.requested', durable: true, schema: z.object({ id: z.string() }) })
    const eventSql = `INSERT INTO probe_wait VALUES ($1,'early',$2)
      ON CONFLICT (id) DO UPDATE SET state='received', event=excluded.event
      WHERE probe_wait.state='waiting' RETURNING state`
    const timeoutSql = `UPDATE probe_wait SET state='timeout' WHERE id=$1 AND state='waiting' RETURNING state`
    // A suspended turn exits immediately. Only PostgreSQL retains the wait.
    class Suspended extends Error {}
    async function turn(app: App) {
      const park = async (id: string, ms: number) => {
        await app.jobs.schedule('returns.timer', { id }, new Date(Date.now() + ms), { idempotencyKey: id })
        const row = await state(id)
        if (row?.state === 'cancelled') throw new Error('cancelled')
        if (row?.state === 'received' || row?.state === 'timeout') return row.state
        throw new Suspended()
      }
      const step: Pick<Steps, 'sleep' | 'waitForEvent'> = {
        async sleep(key, ms) { await park(key, ms) },
        async waitForEvent(_key, event, match) {
          if (event.name !== received.name || match.field !== 'id') throw new Error('unexpected correlation')
          const id = String(match.equals)
          return (await park(id, match.timeoutMs)) === 'timeout'
            ? { kind: 'timeout' } : { kind: 'event', payload: event.schema.parse({ id }) }
        },
      }
      try {
        const result = await step.waitForEvent('receipt', received, { field: 'id', equals: 'late', timeoutMs: 3600000 })
        if (result.kind === 'timeout') return 'expired'
        await step.sleep('cooldown', 3600000)
        return 'accepted'
      } catch (error) {
        if (error instanceof Suspended) return 'waiting'
        throw error
      }
    }
    const turns: string[] = []
    const resume = defineJob({
      name: 'returns.resume', input: z.object({}),
      async run({ app }) { turns.push(await turn(app)) },
    })
    const timer = defineJob({
      name: 'returns.timer', input: z.object({ id: z.string() }),
      async run({ input, app }) {
        await sql.unsafe(timeoutSql, [input.id])
        if (input.id === 'cooldown') await app.jobs.enqueue(resume.name, {}, { idempotencyKey: 'sleep:cooldown' })
      },
    })
    const start = defineJob({
      name: 'returns.start', input: z.object({ cause: z.enum(['event', 'schedule']), event: z.string().optional() }),
      async run({ input, ctx }) {
        await sql`INSERT INTO probe_start VALUES (${input.event ?? ctx.executionId}, ${input.cause}) ON CONFLICT DO NOTHING`
      },
    })
    let interrupt = true
    const secret = randomUUID()
    const open = () => createAppHost({
      models: [], database: { url, migrations: playgroundMigrations },
      authentication: { baseURL: 'http://127.0.0.1:4178', secret },
      delivery: { outbox: { source: 'https://example.test/', targets: [] } },
      modules: [{ name: 'returns', jobs: [timer, start, resume], events: [received, requested], subscriptions: [
        app => app.events.on(received, async ({ payload, actor, eventId }) => {
          if (actor || !eventId) throw new Error('unexpected delivery context')
          await sql.unsafe(eventSql, [payload.id, eventId])
          if (payload.id === 'late') await app.jobs.enqueue(resume.name, {}, { idempotencyKey: 'event:' + eventId })
          if (interrupt) {
            interrupt = false
            throw new Error('interrupted after inbox write')
          }
        }, { id: 'returns.match' }),
        app => app.events.on(requested, async ({ eventId }) => {
          if (!eventId) throw new Error('missing event identity')
          await app.jobs.enqueue(start.name, { cause: 'event', event: eventId }, { idempotencyKey: eventId })
        }, { id: 'returns.start' }),
      ] }],
    }, { production: false })
    const state = async (id: string) => (await sql`SELECT * FROM probe_wait WHERE id=${id}`)[0]
    const first = await open()
    const arm = (id: string) => first.app.jobs.schedule(timer.name, { id }, new Date(Date.now() + 3600000), { idempotencyKey: id })
    try {
      await first.app.events.emit(received, { id: 'early' })
      expect(await first.app.processOutbox()).toMatchObject({ retrying: 1 })
      const before = await state('early')
      expect(before).toMatchObject({ state: 'early', event: expect.any(String) })
      await arm('early')
      expect(await state('early')).toEqual({ ...before, state: 'received' })
      await sql`UPDATE aonida_outbox.content_outbox_delivery SET available_at=now() WHERE target='@returns.match'`
      expect(await first.app.processOutbox()).toMatchObject({ accepted: 1 })
      expect(await state('early')).toEqual({ ...before, state: 'received' })
      expect(await turn(first.app)).toBe('waiting')
      for (const id of ['cancel', 'timeout', 'race']) await arm(id)
      expect(await first.app.processJobs()).toMatchObject({ claimed: 0 })
      expect(await state('late')).toMatchObject({ state: 'waiting' })
    } finally { await first.close() }

    const second = await open()
    try {
      await sql`UPDATE probe_wait SET state='cancelled' WHERE id='cancel' AND state='waiting'`
      for (const id of ['late', 'cancel']) await second.app.events.emit(received, { id })
      expect(await second.app.processOutbox()).toMatchObject({ accepted: 2 })
      expect(await state('late')).toMatchObject({ state: 'received' })
      expect(await state('cancel')).toMatchObject({ state: 'cancelled', event: null })
      expect(await second.app.processJobs()).toMatchObject({ completed: 1 })
      expect(turns).toEqual(['waiting'])
      expect(await state('cooldown')).toMatchObject({ state: 'waiting' })
      // Move only the disposable timers to eligibility. The native runner claims and settles them.
      await sql`UPDATE aonida_jobs.cms_job_execution SET scheduled_at=now()
        WHERE job_name='returns.timer' AND input->>'id' <> 'race'`
      expect(await second.app.processJobs()).toMatchObject({ completed: 5 })
      expect(await second.app.processJobs()).toMatchObject({ completed: 1 })
      expect(turns).toEqual(['waiting', 'accepted'])
      expect(await state('timeout')).toMatchObject({ state: 'timeout' })
      await second.app.events.emit(received, { id: 'timeout' })
      await second.app.processOutbox()
      expect(await state('timeout')).toMatchObject({ state: 'timeout', event: null })
      expect(await state('cancel')).toMatchObject({ state: 'cancelled' })
      expect(await state('late')).toMatchObject({ state: 'received' })
      const peer = new Client({ connectionString: url })
      await peer.connect()
      try {
        const [event, timeout] = await Promise.all([
          sql.unsafe(eventSql, ['race', randomUUID()]), peer.query(timeoutSql, ['race']),
        ])
        expect(event.length + timeout.rows.length).toBe(1)
        expect((await state('race'))?.state).toBe(event.length ? 'received' : 'timeout')
      } finally { await peer.end() }

      await second.app.events.emit(requested, { id: 'start' })
      await second.app.processOutbox()
      const schedule = await second.app.jobs.createSchedule({ name: start.name, input: { cause: 'schedule' }, everyMs: 60000 })
      await sql`UPDATE aonida_jobs.cms_job_schedule SET next_run_at=now() - interval '1 second' WHERE id=${schedule.id}`
      expect(await second.app.processJobs()).toMatchObject({ schedules: 1, completed: 2 })
      expect(await sql`SELECT cause FROM probe_start ORDER BY cause`).toEqual([{ cause: 'event' }, { cause: 'schedule' }])
    } finally { await second.close() }
  })
}, 30000)
