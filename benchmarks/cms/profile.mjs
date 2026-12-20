import { Session } from 'node:inspector/promises'
import assert from 'node:assert/strict'

// Diagnostic process only. Exclude initialization, and retain aggregate samples without source paths.
export async function profile({ call, sql, log, slug }) {
  const session = new Session()
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.start')
  const heapBefore = process.memoryUsage().heapUsed
  const observations = []
  let running = true
  async function observe() {
    while (running) {
      const { rows } = await sql.query(`select count(*)::int as connections,
        count(*) filter(where wait_event_type='Lock')::int as locked,
        coalesce(max(extract(epoch from (clock_timestamp()-xact_start))*1000),0)::float as oldest_ms
        from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()`)
      observations.push(rows[0])
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  const monitor = observe()
  try {
    await Promise.all(
      Array.from({ length: 25 }, async () => {
        for (let i = 0; i < 8; i++) {
          const result = await call('find', 'product', { pagination: { limit: 10, total: true }, sort: ['slug'] })
          assert.equal(result.results[0].slug, slug(1))
        }
      }),
    )
  } finally {
    running = false
    await monitor
  }
  const { profile } = await session.post('Profiler.stop')
  session.disconnect()
  const ticks = {}
  for (const node of profile.nodes) {
    const name = node.callFrame.functionName || '(anonymous)'
    ticks[name] = (ticks[name] || 0) + (node.hitCount || 0)
  }
  log({
    name: 'profile',
    heapBefore,
    heapAfter: process.memoryUsage().heapUsed,
    observations,
    samples: profile.samples.length,
    top: Object.entries(ticks)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20),
  })
}
