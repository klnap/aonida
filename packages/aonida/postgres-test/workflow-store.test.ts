import { expect, test } from 'vite-plus/test'
import { migrate, postgres } from '../src/database/postgres/index.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { playgroundMigrations as folder, withDatabase } from '../../../tooling/testing/postgres/support.js'
import type { Run } from '../../modules/workflows/journal.js'

test('workflow journal, signal winner and delivery fence share the database transaction', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const db = await postgres({ url, migrations: { folder } }).initialize(compileAppSchema({ models: [] }))
    try {
      const job = crypto.randomUUID(), id = crypto.randomUUID()
      const run: Run = { id, name: 'store.test', manifest: 'v1', version: 1, status: 'queued', input: {}, job,
        commands: [], attempts: [], grant: { principal: 'user:one', expires: Date.now()+1000, permissions: [], roles: [] } }
      const admit = (abort: boolean) => db.transaction(async tx => {
        expect(await tx.workflows!.insert(run,'key','a')).toBe(id)
        await tx.jobs!.enqueue({ id: job, name: 'store.resume', input: { id }, maxAttempts: 3, scheduledAt: new Date().toISOString() })
        if (abort) throw Error('abort')
      })
      await expect(admit(true)).rejects.toThrow()
      expect(await db.jobs!.get(job)).toBeNull()
      expect(await db.transaction(tx => tx.workflows!.read(id))).toBeUndefined()
      await admit(false)
      await db.jobs!.claim({ owner: 'first', limit: 1, leaseMs: 30000 })
      await sql`UPDATE public.cms_job_execution SET lease_until=now() - interval '1 second' WHERE id=${job}`
      await db.jobs!.claim({ owner: 'second', limit: 1, leaseMs: 30000 })
      await db.transaction(async tx => {
        expect(await tx.jobs!.fence!(job,1)).toBe(false)
        expect(await tx.jobs!.fence!(job,2)).toBe(true)
        const store = tx.workflows!
        expect(await store.insert({ ...run,id: crypto.randomUUID() },'key','a')).toBe(id)
        expect(await store.insert({ ...run,id: crypto.randomUUID() },'key','b')).toBeUndefined()
        expect(await store.read(id,true)).toEqual(run)
        await store.deliver('token',crypto.randomUUID(),{ n: 1 })
        expect(await store.arm('token',id,'wait',Date.now()+10000)).toEqual({ kind: 'event', payload: { n: 1 } })
        expect(await store.deliver('token',crypto.randomUUID(),{ n: 2 })).toBeUndefined()
        expect(await store.arm('late',id,'wait2',0)).toEqual({ kind: 'timeout' })
      })
      // Observe actual contention while cancellation or the first arm holds the run.
      await db.transaction(tx => tx.workflows!.arm('cancel',id,'wait3',Date.now()+60000))
      for (const token of ['cancel','arming']) {
        let delivery: Promise<string | undefined> | undefined
        try {
          await sql.begin(async tx => {
            await tx`SELECT id FROM public.workflow_run WHERE id=${id} FOR UPDATE`
            if (token === 'arming')
              await tx`INSERT INTO public.workflow_signal(token,run_id,occurrence) VALUES (${token},${id},'wait4')`
            delivery = db.transaction(async connection => {
              const owner = await connection.workflows!.deliver(token,crypto.randomUUID(),{ n: 1 })
              if (owner) await connection.workflows!.read(owner,true)
              return owner
            })
            const deadline = AbortSignal.timeout(5000)
            while (!(await tx`SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`).length)
              deadline.throwIfAborted()
            if (token === 'cancel') {
              // Delivery must not hold the signal while waiting for the run.
              await tx`SELECT token FROM public.workflow_signal WHERE token=${token} FOR UPDATE NOWAIT`
              await tx`UPDATE public.workflow_signal SET closed=true WHERE token=${token}`
            }
          })
        } finally { await delivery }
        expect(await delivery).toBe(token === 'arming' ? id : undefined)
      }
      expect(await db.transaction(tx => tx.workflows!.arm('arming',id,'wait4',0)))
        .toEqual({ kind: 'event',payload: { n: 1 } })
      expect(await sql`SELECT closed,payload FROM public.workflow_signal WHERE token='cancel'`)
        .toEqual([{ closed: true,payload: null }])
      await db.transaction(tx => tx.workflows!.arm('race',id,'return',Date.now()+60000))
      const [winner,matched] = await Promise.all([
        db.transaction(tx => tx.workflows!.arm('race',id,'return',0)),
        db.transaction(tx => tx.workflows!.deliver('race',crypto.randomUUID(),{ n: 1 })),
      ])
      expect(winner?.kind).toBe(matched ? 'event' : 'timeout')
      expect(await db.transaction(tx => tx.workflows!.deliver('race',crypto.randomUUID(),{ n: 2 }))).toBeUndefined()
      await db.transaction(async tx => {
        await tx.workflows!.insert({ ...run,id: crypto.randomUUID(),job: null,status: 'succeeded' },null,'finished')
        await tx.workflows!.insert({ ...run,id: crypto.randomUUID(),job: null,status: 'reconcile' },null,'uncertain')
      })
      await sql`UPDATE public.workflow_run SET updated_at=now() - interval '91 days'`
      await sql`UPDATE public.workflow_signal SET updated_at=now() - interval '91 days'`
      await db.transaction(tx => tx.workflows!.prune())
      expect(await sql`SELECT status FROM public.workflow_run ORDER BY status`).toEqual([
        { status: 'queued' },{ status: 'reconcile' },
      ])
      expect(await sql`SELECT token FROM public.workflow_signal`).toEqual([])
    } finally { await db.close() }
  })
},30000)
