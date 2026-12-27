// Run only after inspecting a paused fixture. Reconciliation may change Media state.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createApp } from 'aonida'
import config from './.aonida/build/app.config.js'

const { cookie } = JSON.parse(readFileSync('/tmp/state'))
const app = await createApp(config)
try {
  const identity = await app.run(({ auth }) => auth.authenticate(new Request(process.env.AUTH_BASE_URL, { headers: { cookie } })))
  assert.equal(identity.status, 'ok')
  const access = { actor: identity.actor }
  if (process.argv[2] === 'failed-upload') {
    const before = await app.run(({ media }) => media.reconcile({}, access))
    assert.deepEqual(before.issues.map(issue => issue.status), ['staged'])
    const cleaned = await app.run(({ media }) => media.reconcile({ stagedGraceMs: 1000 }, access))
    assert.equal(cleaned.cleaned.length, 1)
    assert.equal(cleaned.issues.length, 0)
  }
  const report = await app.run(({ media }) => media.reconcile({}, access))
  assert.equal(report.issues.length, 0)
} finally { await app.close() }
