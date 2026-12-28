import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'vite-plus/test'

const script = new URL('./model-scale.mjs', import.meta.url).pathname

test('records an invalid compiler sample instead of losing the failed case', () => {
  const child = spawnSync(process.execPath, [script, '--sample', '10', 'minimal', 'unknown-export', '1'], {
    encoding: 'utf8',
  })
  assert.equal(child.status, 1, child.stderr)
  const result = JSON.parse(child.stdout)
  assert.equal(result.size, 10)
  assert.equal(result.export, 'unknown-export')
  assert.equal(result.compilerStatus, 'failed')
  assert.equal(result.sampleCount, 1)
  assert.equal(typeof result.revision, 'string')
  assert.equal(typeof result.elapsedMs, 'number')
  assert.equal(typeof result.memory.peakRssBytes, 'number')
  assert.ok(result.phasesMs)
  assert.equal(result.artifactBytes, null)
  assert.equal(result.failedSamples[0].phase, 'harness')
  assert.match(result.failedSamples[0].diagnostics[0].message, /exportMode/)
})

test('rejects invalid matrix settings before starting child compilers', () => {
  const child = spawnSync(process.execPath, [script, '--sizes', '0', '--runs', '1'], { encoding: 'utf8' })
  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /sizes must be positive integers/)
})
