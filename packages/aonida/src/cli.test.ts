import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('generator help and options are handled before opening a project or writing files', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-help-'))
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args], { cwd, encoding: 'utf8' })
  try {
    for (const command of ['migration:create', 'types:generate']) {
      const help = invoke(command, '--help')
      expect(help.status).toBe(0)
      expect(help.stdout).toContain(command)
      const unsupported = invoke(command, '--json')
      expect(unsupported.status).toBe(1)
      expect(unsupported.stderr + unsupported.stdout).toContain('Invalid arguments')
    }
    expect(invoke('migrate', '-h').status).toBe(0)
    expect(readdirSync(cwd)).toEqual([])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)
