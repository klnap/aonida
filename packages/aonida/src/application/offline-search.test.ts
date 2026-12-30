import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('offline registration stays unverified after a declaration edit or project switch', () => {
  const root = mkdtempSync(join(tmpdir(), 'aonida-snapshot-'))
  const invoke = (cwd: string, args: string[], input = '') => {
    const result = spawnSync('bun', [join(import.meta.dirname, '../cli.ts'), ...args, '--json'], {
      cwd, input, encoding: 'utf8',
    })
    return JSON.parse(result.stdout)
  }
  try {
    const first = join(root, 'first'), second = join(root, 'second')
    const snapshot = (cwd: string, name: string) => {
      writeFileSync(join(cwd, 'app.config.ts'), `export default { models: [], modules: [{ name: '${name}' }] }`)
      const compact = invoke(cwd, ['app:info', '--only', 'modules'])
      expect(compact.modules).toEqual([name])
      return compact
    }
    mkdirSync(first)
    mkdirSync(second)
    const previous = snapshot(first, 'review')
    const foreign = snapshot(second, 'catalog')
    const edited = snapshot(first, 'editorial')
    expect(foreign.version).toBe(previous.version)
    expect(edited.version).toBe(previous.version)
    const lookup = (cwd: string, data: unknown) =>
      invoke(cwd, ['examples', 'search', 'review.notice', '--app-info'], JSON.stringify(data))
    for (const project of [first, second]) {
      writeFileSync(join(project, 'app.config.ts'), 'throw Error("offline reader executed configuration")')
      expect(lookup(project, previous).results[0].availability).toMatchObject({
        registration: 'registered', evidence: 'unverified_snapshot', readiness: 'unknown', contribution: 'unknown',
      })
    }
    expect(lookup(first, foreign).results[0].availability).toMatchObject({
      registration: 'disabled', evidence: 'unverified_snapshot',
    })
    const legacy = { version: previous.version, modules: [] }
    expect(lookup(second, legacy).results[0].availability.evidence).toBe('unverified_snapshot')
    expect(lookup(second, { ...legacy, truncated: true }).status).toBe('invalid_app_info')
  } finally { rmSync(root, { force: true, recursive: true }) }
}, 30000)
