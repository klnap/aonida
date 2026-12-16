import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test, expect } from 'vite-plus/test'
import { migrate } from 'aonida/database/postgres'
import { playgroundMigrations as migrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('native continuation survives worker death before and after the Operation commits', async () => {
  await withDatabase(async (url,sql) => {
    await migrate({ url,folder: migrations })
    const worker = async (phase: string) => {
      const child = fork(fileURLToPath(new URL('./workflow-worker.ts',import.meta.url)),[], {
        execArgv: [],stdio: ['ignore','ignore','inherit','ipc'],
      })
      const exited = once(child,'exit')
      let recovered = false
      try {
        const ready = once(child,'message',{ signal: AbortSignal.timeout(30000) })
        child.send({ url,migrations,phase })
        expect((await Promise.race([ready,exited]))[0]).toBe(phase)
        recovered = phase === 'recover'
      } finally {
        if (!recovered) child.kill('SIGKILL')
        const [code,signal] = await exited
        if (phase === 'recover') expect(code).toBe(0)
        else expect(signal).toBe('SIGKILL')
      }
    }
    const effects = () => sql`SELECT * FROM aonida_outbox.content_outbox_event`
    await worker('before')
    expect(await effects()).toHaveLength(0)
    await sql`UPDATE aonida_jobs.cms_job_execution SET lease_until=now() - interval '1 second' WHERE status='running'`
    await worker('after')
    expect(await effects()).toHaveLength(1)
    expect(await sql`SELECT status, body->'commands'->0->>'result' AS receipt FROM aonida_workflows.workflow_run`)
      .toEqual([{ status: 'queued',receipt: 'HAT' }])
    await worker('recover')
    expect(await effects()).toHaveLength(1)
    expect(await sql`SELECT status, body->>'output' AS output FROM aonida_workflows.workflow_run`)
      .toEqual([{ status: 'succeeded',output: 'HAT' }])
  })
},120000)
