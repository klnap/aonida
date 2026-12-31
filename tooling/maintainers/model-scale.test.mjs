import { acceptedCompilerSample } from './model-scale-result.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'vite-plus/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { consumerModuleName, directoryFootprint } from './packed-readiness.mjs'

const script = new URL('./model-scale.mjs', import.meta.url).pathname
const schemaScript = new URL('./model-scale-schema.mjs', import.meta.url).pathname

test('packed consumer measurements report installed file bytes and hide local paths in module names', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aonida-scale-footprint-'))
  try {
    mkdirSync(join(directory, 'node_modules', '@scope', 'package'), { recursive: true })
    writeFileSync(join(directory, 'node_modules', '@scope', 'package', 'index.js'), 'export {}')
    writeFileSync(join(directory, 'consumer.mjs'), 'import "@scope/package"')
    assert.deepEqual(directoryFootprint(join(directory, 'node_modules')), { bytes: 9, files: 1 })
    assert.equal(consumerModuleName(new URL('file://' + join(directory, 'node_modules/@scope/package/index.js')).href, directory), '@scope/package')
    assert.equal(consumerModuleName(new URL('file://' + join(directory, 'consumer.mjs')).href, directory), 'consumer')
    assert.equal(consumerModuleName('node:fs', directory), undefined)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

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
  assert.deepEqual(result.runtime, { status: 'not-requested' })
})

test('keeps fixture and process metadata comparable across export variants', () => {
  const samples = ['bounded', 'inferred'].map(mode => {
    const child = spawnSync(process.execPath, [script, '--sample', '10', 'minimal', mode, '2'], { encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    return JSON.parse(child.stdout)
  })
  const [bounded, inferred] = samples
  assert.equal(bounded.fixtureHash, inferred.fixtureHash)
  assert.equal(bounded.inputHash, bounded.schemaHash)
  assert.equal(inferred.inputHash, inferred.schemaHash)
  assert.equal(bounded.schemaHash, inferred.schemaHash)
  for (const sample of samples) {
    assert.match(sample.fixtureHash, /^[a-f0-9]{64}$/)
    assert.equal(sample.sample, 2)
    assert.equal(sample.run, 2)
    assert.equal(sample.sampleCount, 1)
    assert.equal(typeof sample.processIdentity.pid, 'number')
    assert.equal(sample.processIdentity.state, 'cold')
    assert.equal(typeof sample.memory.rssBytes, 'number')
    assert.equal(typeof sample.memory.heapUsedBytes, 'number')
    assert.equal(typeof sample.memory.peakRssBytes, 'number')
  }
}, 30_000)

test('inferred export limits cannot mask an independent declaration emit failure', () => {
  const limit = { phase: 'typecheck', status: 'failed', diagnostics: [{ code: 7056 }] }
  const emit = { ...limit, phase: 'declaration-emit' }
  const sample = { compilerStatus: 'failed', failedSamples: [limit, emit] }
  assert.equal(acceptedCompilerSample('inferred', sample), true)
  assert.equal(acceptedCompilerSample('bounded', sample), false)
  for (const other of [
    { ...emit, diagnostics: [] },
    { ...emit, diagnostics: [{ code: 7056 }, { code: 2307 }] },
    { ...emit, phase: 'harness' },
  ]) assert.equal(acceptedCompilerSample('inferred', { ...sample, failedSamples: [limit, other] }), false)
})

test('marks runtime measurements unavailable without a disposable PostgreSQL fixture', () => {
  const env = { ...process.env }
  delete env.AONIDA_TEST_POSTGRES_ADMIN_URL
  const child = spawnSync(process.execPath, [script, '--runtime', '10', 'nested', '1'], { encoding: 'utf8', env })
  assert.equal(child.status, 0, child.stderr)
  const result = JSON.parse(child.stdout)
  assert.equal(result.status, 'unavailable')
  assert.equal(result.profile, 'api-host')
  assert.equal(result.failedPhase, 'database-configuration')
  assert.equal(result.code, 'RUNTIME_DATABASE_UNAVAILABLE')
  assert.match(result.fixtureHash, /^[a-f0-9]{64}$/)
  assert.equal(result.inputHash, result.fixtureHash)
  assert.equal(result.sample, 1)
  assert.equal(result.sampleCount, 1)
  assert.deepEqual(result.processIdentity, { pid: result.pid, state: 'cold' })
  assert.equal(result.processIdentity.state, 'cold')
  const repeated = spawnSync(process.execPath, [script, '--runtime', '10', 'nested', '1'], { encoding: 'utf8', env })
  assert.equal(repeated.status, 0, repeated.stderr)
  assert.equal(JSON.parse(repeated.stdout).fixtureHash, result.fixtureHash)
})

test('rejects invalid matrix settings before starting child compilers', () => {
  const child = spawnSync(process.execPath, [script, '--sizes', '0', '--runs', '1'], { encoding: 'utf8' })
  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /sizes must be positive integers/)
})

test('rejects invalid runtime profile sizes before starting profile processes', () => {
  const child = spawnSync(process.execPath, [script, '--runtime-sizes', '0'], { encoding: 'utf8' })
  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /runtime-sizes must be positive integers/)
})

test('refuses non-generated, non-loopback, and option-bearing schema targets before connecting', () => {
  const targets = [
    'postgresql://bench:bench@127.0.0.1:1/not-generated',
    'postgresql://bench:bench@0.0.0.0:1/aonida_test_0123456789abcdef0123456789abcdef',
    'postgresql://bench:bench@127.0.0.1:1/aonida_test_0123456789abcdef0123456789abcdef?search_path=public',
    'postgresql://bench:bench@127.0.0.1:1/aonida_test_0123456789abcdef0123456789abcdef#unsafe',
  ]
  for (const target of targets) {
    const child = spawnSync('bun', [schemaScript, '10', 'minimal'], {
      encoding: 'utf8', env: { ...process.env, AONIDA_SCALE_DATABASE_URL: target },
    })
    assert.equal(child.status, 2, child.stderr)
    assert.match(child.stderr, /generated loopback test database without URL query or fragment/)
  }
}, 20_000)
