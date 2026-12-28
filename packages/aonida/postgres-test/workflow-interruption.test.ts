import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test, expect } from 'vite-plus/test'
import { migrate } from 'aonida/database/postgres'
import { Model } from '../src/index.js'
import { text } from '../src/fields.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { diffSchema } from '../src/database/postgres/migrations.js'
import { playgroundMigrations as migrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('native continuation survives worker death before and after the Operation commits', async () => {
  await withDatabase(async (url,sql) => {
    await migrate({ url,folder: migrations })
    const model = Model({ name: 'items',localization: 'none',lifecycle: { drafts: true,revisions: true },
      schema: { title: text({ required: true }) } })
    const schema = compilePostgresSchema(compileAppSchema({ models: [model] }))
    const plan = await diffSchema({ url,schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    type Receipt = { id: string; version: number }
    const provider = new Map<string, Receipt>()
    let submissions = 0
    const worker = async (phase: string) => {
      const child = fork(fileURLToPath(new URL('./workflow-worker.ts',import.meta.url)),[], {
        execArgv: [],stdio: ['ignore','ignore','inherit','ipc'],
      })
      const exited = once(child,'exit')
      let recovered = false
      try {
        const ready = once(child,'message',{ signal: AbortSignal.timeout(30000) })
        child.send({ url,migrations,phase })
        const [message] = await Promise.race([ready, exited])
        if (phase === 'accepted' || phase === 'recover') {
          if (!message || typeof message !== 'object' || !('key' in message) ||
            typeof message.key !== 'string' || !message.key || !('receipt' in message)) throw Error('Expected provider request')
          const request = message as { key: string; receipt: Receipt }
          submissions++
          if (!provider.has(request.key)) provider.set(request.key, request.receipt)
          if (phase === 'accepted') return // Lose the response after acceptance.
          const done = once(child, 'message', { signal: AbortSignal.timeout(30000) })
          child.send(provider.get(request.key)!)
          expect((await Promise.race([done, exited]))[0]).toBe(phase)
        } else expect(message).toBe(phase)
        recovered = phase === 'recover'
      } finally {
        if (!recovered) child.kill('SIGKILL')
        const [code,signal] = await exited
        if (phase === 'recover') expect(code).toBe(0)
        else expect(signal).toBe('SIGKILL')
      }
    }
    const effects = () => sql`SELECT * FROM public.content_outbox_event`
    const drafts = () => sql`SELECT document_id FROM items_revisions WHERE status='draft'`
    await worker('before')
    expect(await drafts()).toHaveLength(0)
    expect(await effects()).toHaveLength(0)
    expect(await sql`UPDATE public.cms_job_execution SET lease_until=now() - interval '1 second' WHERE status='running' RETURNING id`).toHaveLength(1)
    await worker('after')
    expect(await effects()).toHaveLength(0)
    const [checkpoint] = await sql`SELECT status, body->'commands'->1->'result' AS receipt FROM public.workflow_run`
    expect(checkpoint?.status).toBe('queued')
    expect(checkpoint?.receipt).toMatchObject({ version: 1 })
    const receipt = checkpoint!.receipt as { id: string; version: number }
    expect(await sql`SELECT resource_id,action FROM public.operation_logs WHERE resource_model='items' AND resource_id=${receipt.id}`)
      .toEqual([{ resource_id: receipt.id,action: 'content.create' }])
    expect(await drafts()).toEqual([{ document_id: receipt.id }])
    await worker('accepted')
    expect([...provider.values()]).toEqual([receipt])
    expect(await effects()).toHaveLength(0)
    expect(await sql`UPDATE public.cms_job_execution SET lease_until=now() - interval '1 second' WHERE status='running' RETURNING id`).toHaveLength(1)
    await worker('recover')
    expect(submissions).toBe(2)
    expect([...provider.values()]).toEqual([receipt])
    expect(await drafts()).toEqual([{ document_id: receipt.id }])
    expect(await sql`SELECT status, body->'output' AS output FROM public.workflow_run`)
      .toEqual([{ status: 'succeeded',output: receipt }])
    expect(await sql`SELECT resource_id,action FROM public.operation_logs WHERE resource_model='items'`)
      .toEqual([{ resource_id: receipt.id,action: 'content.create' }])
    expect(await effects()).toHaveLength(1)
  })
},120000)
