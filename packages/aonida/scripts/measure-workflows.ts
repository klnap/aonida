// Run from the repository root against an otherwise idle disposable cluster after building aonida.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { Client } from 'pg'
import { z } from 'zod'
import { createApp, defineOperation, defineWorkflow } from 'aonida'
import { createTestDatabase } from 'aonida/testing'

const adminUrl = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
assert(adminUrl && ['127.0.0.1','localhost','[::1]'].includes(new URL(adminUrl).hostname))
const migrations = resolve('apps/playground/migrations')
const access = { permission: 'documents:read' } as const
const item = defineOperation({ name: 'measure.item',workflow: 'transactional',access,input: z.number(),
  run() { return randomBytes(3072).toString('base64') } })
for (const size of [1,16,64,128]) {
  const flow = defineWorkflow({ name: 'measure.serial',version: 1,input: z.number(),access,
    system: { access: { permissions: [access.permission],models: [],locales: [] },scheduleInput: size },
    async run({ input,step }) {
      for (let i=0;i<input;i++) await step.run(String(i),item,i)
      return input
    } })
  const fixture = await createTestDatabase({ adminUrl,migrations })
  const db = new Client({ connectionString: fixture.url })
  try {
    await db.connect()
    const app = await createApp({ models: [],modules: [{ name: 'measure',operations: [item],workflows: [flow] }],
      database: { url: fixture.url,migrations } },{ production: false })
    try {
      const [{ lsn }] = (await db.query('SELECT pg_current_wal_insert_lsn() AS lsn')).rows
      const start = performance.now(), baseline = process.memoryUsage.rss()
      let peak = baseline
      const times: number[] = []
      await app.jobs.enqueue('workflows.start.measure.serial',{})
      for (let turn=0;turn<size+2;turn++) {
        const before = performance.now()
        const result = await app.processJobs({ limit: 1 })
        assert.equal(result.completed,1)
        if (turn>0) times.push(performance.now()-before)
        peak = Math.max(peak,process.memoryUsage.rss())
      }
      const elapsed = performance.now()-start
      const [row] = (await db.query(`SELECT status,body->'output' AS result,pg_column_size(body) AS bytes,
        pg_wal_lsn_diff(pg_current_wal_insert_lsn(),$1)::bigint AS wal FROM aonida_workflows.workflow_run`,[lsn])).rows
      assert.equal(row.status,'succeeded')
      assert.equal(row.result,size)
      times.sort((a,b) => a-b)
      console.log('MEASURE',JSON.stringify({ size,elapsedMs: Math.round(elapsed),resumeJobs: times.length,
        p50Ms: Math.round(times[Math.floor(times.length/2)]!),p95Ms: Math.round(times[Math.floor(times.length*0.95)]!),
        rssStart: baseline,rssSampleMax: peak,bodyBytes: row.bytes,walBytes: Number(row.wal) }))
    } finally { await app.close() }
  } finally { await db.end(); await fixture.dispose() }
}
