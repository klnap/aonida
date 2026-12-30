import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('app:contract snapshots and compares inert JSON through isolated CLI output', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-public-contract-'))
  const cli = join(import.meta.dirname, '../cli.ts')
  try {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'public-contract-cli-fixture' }))
    symlinkSync(join(import.meta.dirname, '../../../../node_modules'), join(cwd, 'node_modules'))
    const invoke = (...args: string[]) => spawnSync('bun', [cli, 'app:contract', 'articles', ...args], { cwd, encoding: 'utf8', timeout: 30000 })
    const writeConfig = (withTitle: boolean, withModel = true) => writeFileSync(join(cwd, 'app.config.ts'), [
      `import { Model, text } from ${JSON.stringify(join(import.meta.dirname, '../models/declarations.ts'))}`,
      `export default { models: ${withModel ? `[Model({ name: 'articles', content: { public: true }, schema: { ${withTitle ? "title: text({ content: { public: true, filter: ['equals', 'contains'], sort: true } })" : ''} } })]` : '[]'} }`,
    ].join('\n'))
    writeConfig(true)
    const snapshot = invoke('--json')
    expect(snapshot.status, snapshot.stderr + snapshot.stdout).toBe(0)
    const baseline = JSON.parse(snapshot.stdout)
    expect(baseline).toMatchObject({ format: 'aonida.public-contract', project: 'public-contract-cli-fixture', model: 'articles', modelAvailable: true,
      capabilities: [{ path: 'title', selectable: true, filters: ['contains', 'equals'], sortable: true }] })
    const baselinePath = join(cwd, 'baseline.json')
    writeFileSync(baselinePath, JSON.stringify(baseline))

    const unchanged = invoke('--baseline', baselinePath, '--json')
    expect(unchanged.status, unchanged.stderr + unchanged.stdout).toBe(0)
    expect(JSON.parse(unchanged.stdout)).toMatchObject({ status: 'unchanged', model: 'articles' })

    const config = join(cwd, 'app.config.ts')
    const original = readFileSync(config, 'utf8')
    const migrations = join(cwd, 'migrations')
    mkdirSync(migrations)
    const migration = join(migrations, 'existing.sql')
    writeFileSync(migration, 'SELECT 1;')
    const inventory = () => ({
      files: readdirSync(cwd).sort(),
      migrations: readdirSync(migrations).sort(),
      contents: [config, baselinePath, migration].map(path => readFileSync(path, 'utf8')),
    })
    for (const [operation, candidate] of [
      ['sort', original.replace('sort: true', 'sort: false')],
      ['filter', original.replace(", 'contains'", '')],
      ['selection', original.replace("public: true, filter: ['equals', 'contains'], sort: true", 'public: false')],
    ] as const) {
      expect(candidate).not.toBe(original)
      writeFileSync(config, candidate)
      const before = inventory()
      const args = ['--baseline', baselinePath]
      const json = invoke(...args, '--json')
      expect(json.status, json.stderr + json.stdout).toBe(1)
      expect(JSON.parse(json.stdout).changes).toMatchObject([{ change: 'breaking', path: 'title', operation }])
      expect(invoke(...args, '--json').stdout).toBe(json.stdout)
      const human = invoke(...args)
      expect(human.status).toBe(json.status)
      expect(human.stdout).toContain(`breaking: title (${operation})`)
      expect(inventory()).toEqual(before)
    }

    writeConfig(false, false)
    const droppedModel = invoke('--baseline', baselinePath, '--json')
    expect(droppedModel.status).toBe(1)
    expect(JSON.parse(droppedModel.stdout).changes).toMatchObject([{ change: 'breaking', path: 'articles', operation: 'model' }])

    const foreign = join(cwd, 'foreign.json')
    writeFileSync(foreign, JSON.stringify({ ...baseline, project: 'private-baseline-sentinel' }))
    const rejected = invoke('--baseline', foreign, '--json')
    expect(rejected.status).toBe(1)
    expect(JSON.parse(rejected.stdout)).toHaveProperty('diagnostic')
    expect(rejected.stdout + rejected.stderr).not.toContain('private-baseline-sentinel')
    expect(readFileSync(foreign, 'utf8')).toContain('private-baseline-sentinel')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 60000)
