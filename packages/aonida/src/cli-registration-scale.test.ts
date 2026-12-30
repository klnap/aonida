import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('compact app registration survives large unrelated schemas and feeds offline discovery', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-registration-scale-'))
  const invoke = (args: string[], input = '') => spawnSync('bun', [
    join(import.meta.dirname, 'cli.ts'), ...args,
  ], { cwd, input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  try {
    writeFileSync(join(cwd, 'app.config.ts'), `
      import { Model, text } from ${JSON.stringify(join(import.meta.dirname, 'models/declarations.ts'))}
      const models = Array.from({ length: 1000 }, (_, index) => Model({
        name: 'record' + String.fromCharCode(97 + Math.floor(index / 676), 97 + Math.floor(index / 26) % 26, 97 + index % 26),
        schema: Object.fromEntries(Array.from({ length: 16 }, (_, field) => ['field' + field, text()])),
      }))
      export default { models, modules: [{ name: 'review' }] }
    `)
    const full = invoke(['app:info', '--json'])
    expect(full.status, full.stderr + full.stdout).toBe(0)
    const compact = invoke(['app:info', '--only', 'modules', '--json'])
    expect(compact.status, compact.stderr + compact.stdout).toBe(0)
    expect(Buffer.byteLength(compact.stdout)).toBeLessThan(1024 * 1024)
    const snapshot = JSON.parse(compact.stdout)
    expect(snapshot.modules).toEqual(JSON.parse(full.stdout).modules)
    expect(JSON.parse(full.stdout).models).toHaveLength(1000)
    const discovery = invoke(['examples', 'search', 'review.notice', '--app-info', '--json'], compact.stdout)
    expect(discovery.status, discovery.stderr + discovery.stdout).toBe(0)
    expect(JSON.parse(discovery.stdout).results[0].availability).toMatchObject({
      registration: 'registered', readiness: 'unknown', contribution: 'unknown',
      evidence: 'unverified_snapshot',
    })
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 60000)
