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
      await sql`UPDATE aonida_jobs.cms_job_execution SET lease_until=now() - interval '1 second' WHERE id=${job}`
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
      await sql`UPDATE aonida_workflows.workflow_run SET updated_at=now() - interval '91 days'`
      await sql`UPDATE aonida_workflows.workflow_signal SET updated_at=now() - interval '91 days'`
      await db.transaction(tx => tx.workflows!.prune())
      expect(await sql`SELECT status FROM aonida_workflows.workflow_run ORDER BY status`).toEqual([
        { status: 'queued' },{ status: 'reconcile' },
      ])
      expect(await sql`SELECT token FROM aonida_workflows.workflow_signal`).toEqual([])
    } finally { await db.close() }
  })
},30000)
