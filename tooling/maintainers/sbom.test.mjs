import { expect, test } from 'vite-plus/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('installed graph resolves nested, hoisted, scoped, peer and optional packages', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-graph-'))
  const script = (name) => resolve('examples/production/' + name + '.mjs')
  const write = (file, value) => writeFileSync(join(cwd, file), value)
  const manifest = (path, data) => {
    const dir = path ? 'node_modules/' + path : '.'
    mkdirSync(join(cwd, dir), { recursive: true })
    write(
      dir + '/package.json',
      JSON.stringify({
        name: path.split('node_modules/').at(-1) || 'test-app',
        version: '1.0.0',
        ...data,
      }),
    )
  }
  const graph = () =>
    JSON.parse(
      execFileSync(process.execPath, ['--input-type=module'], {
        cwd,
        stdio: 'pipe',
        input: ['runtime-policy', 'runtime-graph']
          .map((name) => readFileSync(script(name), 'utf8'))
          .join('\n'),
      }),
    )
  const bom = (nodes) => {
    write('runtime-graph.json', JSON.stringify(nodes))
    return JSON.parse(execFileSync(process.execPath, [script('sbom')], { cwd, stdio: 'pipe' }))
  }
  try {
    manifest('', { dependencies: { aonida: '1', x: '1', tailwindcss: '4' } })
    manifest('aonida', {
      dependencies: { x: '2' },
      optionalDependencies: { missing: '1', '@s/pkg': '1' },
    })
    manifest('aonida/node_modules/x', { version: '2.0.0', peerDependencies: { '@s/pkg': '1' } })
    manifest('x', { dependencies: { '@s/pkg': '1' } })
    expect(graph).toThrow(/Missing|Command failed/)
    manifest('@s/pkg', { dependencies: { x: '1' } })
    const nodes = graph()
    const rows = nodes
      .slice(1)
      .map((n) => [n.path, n.version, 'direct', 'MIT', '-', 'yes', '-'].join('\t'))
    write(
      'distribution.tsv',
      [
        'installed_path\tversion\trole\tdeclared_license\troot_notices\truntime\tdashboard_version_match',
        ...rows,
        'ui\t1.0.0\tdirect\tMIT\t-\t-\tyes',
      ].join('\n'),
    )
    const report = bom(nodes)
    expect(bom(graph())).toEqual(report)
    expect(report.dependencies).toEqual([
      { ref: 'application', dependsOn: ['npm:aonida', 'npm:x'] },
      { ref: 'npm:@s/pkg', dependsOn: ['npm:x'] },
      { ref: 'npm:aonida', dependsOn: ['npm:@s/pkg', 'npm:aonida/node_modules/x'] },
      { ref: 'npm:aonida/node_modules/x', dependsOn: ['npm:@s/pkg'] },
      { ref: 'npm:x', dependsOn: ['npm:@s/pkg'] },
    ])
    for (const bad of [
      nodes.slice(1),
      nodes.slice(0, -1),
      [...nodes, nodes[1]],
      [{ ...nodes[0], targets: ['missing'] }, ...nodes.slice(1)],
      [{ ...nodes[0], targets: ['aonida', 'aonida'] }, ...nodes.slice(1)],
      [nodes[0], { ...nodes[1], version: '0' }, ...nodes.slice(2)],
    ])
      expect(() => bom(bad)).toThrow()
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
