import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vite-plus/test'
import { checkpoint, reserve } from './checkpoint.js'
import { fixture } from './fixture.js'

test('nested Operations, receipt, compensation and wakeup commit together across worker death', async () => {
  await fixture(async ({ host, actor, sql, config, email, password }) => {
    const history = () => sql`SELECT r.key, output, compensation, j.input, r.xmin = j.xmin AND r.xid = d.xid AS same_write
      FROM probe_receipt r JOIN public.cms_job_execution j ON j.id=r.wake
      JOIN probe_write d ON d.id = r.output->>'id' ORDER BY r.key`
    const checkTotals = async (effects: number, receipts = effects) => {
      expect(await host.app.api.find({ pagination: { total: true }, model: 'reservation' }, { actor }))
        .toMatchObject({ pagination: { total: { items: effects } } })
      expect(await sql`SELECT
        (SELECT count(*)::int FROM probe_receipt) AS receipts,
        (SELECT count(*)::int FROM public.cms_job_execution WHERE job_name='probe.resume') AS wakes`)
        .toEqual([{ receipts, wakes: receipts }])
    }
    const execute = (key: string) => checkpoint(host, actor, key, reserve, { title: key }, { prepare: result => result })
    await expect(execute('invalid')).rejects.toMatchObject({ code: 'INVALID_OPERATION_OUTPUT' })
    await expect(checkpoint(host, actor, 'abort', reserve, { title: 'abort' }, {
      beforeCommit: async () => { throw new Error('abort') },
    })).rejects.toThrow('abort')
    await checkTotals(0)
    expect(await history()).toEqual([])

    for (const phase of ['before', 'after']) {
      const child = fork(fileURLToPath(new URL('./crash-worker.ts', import.meta.url)), [], {
        execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      })
      const exited = once(child, 'exit')
      try {
        const ready = once(child, 'message', { signal: AbortSignal.timeout(15000) })
        child.send({ config, email, password, phase })
        const [message] = await Promise.race([ready, exited])
        expect(message).toBe(phase)
      } finally {
        child.kill('SIGKILL')
        expect((await exited)[1]).toBe('SIGKILL')
      }
      await checkTotals(phase === 'before' ? 0 : 1)
      expect(await history()).toHaveLength(phase === 'before' ? 0 : 1)
    }
    const [saved] = await history()
    expect(saved).toMatchObject({ key: 'after', input: { key: 'after' }, same_write: true,
      output: { id: expect.any(String), version: 1 }, compensation: saved!.output })
    // Simulate a lost acknowledgement at the caller boundary after real COMMIT.
    const recover = async (key: string) => (await sql`SELECT output FROM probe_receipt WHERE key=${key}`)[0]?.output ?? execute(key)
    await expect(execute('lost').then(() => { throw new Error('lost response') })).rejects.toThrow('lost response')
    expect(await recover('lost')).toEqual((await history())[1]!.output)
    await checkTotals(2)
    const race = await Promise.allSettled([execute('race'), execute('race')])
    expect(race.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    await checkTotals(3)
    expect(await history()).toHaveLength(3)

    // Negative control. A top-level Operation has committed before a separate checkpoint fails.
    await host.app.api.execute(reserve, { title: 'orphan' }, { actor })
    await expect(sql.begin(async tx => {
      await tx`INSERT INTO probe_receipt (key, output, compensation, wake) VALUES ('orphan', '{}', NULL, gen_random_uuid())`
      throw new Error('second transaction failed')
    })).rejects.toThrow('second transaction failed')
    await checkTotals(4, 3)
    expect(await history()).toHaveLength(3)
  })
}, 60000)

test('a replaced native Job lease fences the local write and its checkpoint', async () => {
  await fixture(async ({ host, actor, sql }) => {
    const store = host.services.database!.jobs!
    const job = crypto.randomUUID()
    await store.enqueue({ id: job, name: 'probe.delivery', input: {}, maxAttempts: 3, scheduledAt: new Date().toISOString() })
    await store.claim({ owner: 'first', limit: 1, leaseMs: 30000 })
    await sql`UPDATE public.cms_job_execution SET lease_until = now() - interval '1 second' WHERE id = ${job}`
    const [replacement] = await store.claim({ owner: 'second', limit: 1, leaseMs: 30000 })
    expect(replacement).toMatchObject({ id: job, attempts: 2 })
    const write = (owner: string, attempt: number) => checkpoint(host, actor, 'fenced', reserve, { title: owner }, {
      fence: { job, owner, attempt },
    })
    await expect(write('first', 1)).rejects.toThrow()
    expect(await host.app.api.find({ pagination: { total: true }, model: 'reservation' }, { actor }))
      .toMatchObject({ pagination: { total: { items: 0 } } })
    await write('second', 2)
    expect(await host.app.api.find({ pagination: { total: true }, model: 'reservation' }, { actor }))
      .toMatchObject({ pagination: { total: { items: 1 } } })
    expect(await sql`SELECT key FROM probe_receipt`).toEqual([{ key: 'fenced' }])
  })
}, 30000)
