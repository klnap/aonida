import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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

test('agents:update matches the starter, preserves owner text and refuses ambiguous markers', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-rules-'))
  const rules = join(cwd, 'AGENTS.md')
  const starter = readFileSync(join(import.meta.dirname, '../../create-aonida/starter/AGENTS.md'), 'utf8')
  const update = () => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'agents:update'], { cwd, encoding: 'utf8' })
  try {
    expect(update().status).toBe(0)
    expect(readFileSync(rules, 'utf8')).toBe(starter)
    const owned = 'Owner\r\n' + starter + 'After\r\n'
    writeFileSync(rules, owned.replace('Version-matched documentation', 'Old version'))
    expect(update().status).toBe(0)
    expect(update().status).toBe(0)
    expect(readFileSync(rules, 'utf8')).toBe(owned)
    const duplicate = owned + starter
    writeFileSync(rules, duplicate)
    const result = update()
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).toContain('repair the BEGIN and END markers')
    expect(readFileSync(rules, 'utf8')).toBe(duplicate)
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)

test('agents:update --check inspects only the managed block without importing configuration or writing', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida Łódź '))
  const file = join(cwd,'AGENTS.md')
  const check = () => spawnSync('bun',[join(import.meta.dirname,'cli.ts'),'agents:update','--check'],{cwd,encoding:'utf8'})
  try {
    writeFileSync(join(cwd,'app.config.ts'),"throw new Error('never load')")
    expect(check().status).toBe(1)
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
    const original = readFileSync(join(import.meta.dirname,'../../create-aonida/starter/AGENTS.md'),'utf8')
    for (const [content, status] of [[original,0],['Owner notes',1],[original+original,1],[original.replace('Version-matched','Old'),1]] as const) {
      writeFileSync(file,content)
      expect(check().status).toBe(status)
      expect(readFileSync(file,'utf8')).toBe(content)
    }
  } finally { rmSync(cwd,{recursive:true,force:true}) }
},15000)

test('read-only JSON inspections withhold import output and exceptions even for migration status', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida 診断 '))
  try {
    writeFileSync(join(cwd, 'app.config.ts'), [
      "console.log('Bearer synthetic-sentinel')",
      "console.error('postgres://synthetic-sentinel@localhost/db')",
      "throw new Error('https://example.invalid/?signature=synthetic-sentinel')",
    ].join('\n'))
    for (const command of ['config:validate', 'app:info', 'doctor', 'migration:status']) {
      const result = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), command, '--json'], { cwd, encoding: 'utf8' })
      expect(result.status).toBe(1)
      expect(result.stdout + result.stderr).not.toContain('synthetic-sentinel')
      expect(result.stderr).toBe('')
      expect(JSON.parse(result.stdout)).toMatchObject({
        phase: 'configuration',
        diagnostic: { code: 'APPLICATION_ERROR', remediation: expect.any(String) },
      })
    }
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)
