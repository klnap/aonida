import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

test('new Bun workspaces inherit package direction, SDK independence and cycle checks', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-boundaries-'))
  const write = (dir, data) => {
    mkdirSync(join(cwd, dir), { recursive: true })
    writeFileSync(join(cwd, dir, 'package.json'), JSON.stringify(data))
  }
  const check = () =>
    execFileSync(process.execPath, ['-e', "require('./.dependency-cruiser.cjs')"], {
      cwd,
      stdio: 'pipe',
    })
  try {
    copyFileSync('.dependency-cruiser.cjs', join(cwd, '.dependency-cruiser.cjs'))
    write('.', { workspaces: ['packages/*', 'apps/*'] })
    write('packages/modules', { name: 'modules' })
    write('packages/sdk', { name: '@aonida/sdk' })
    write('packages/new', { name: 'new', dependencies: { modules: 'workspace:*' } })
    write('apps/client', { name: 'client', dependencies: { new: 'workspace:*' } })
    expect(check).not.toThrow()
    write('packages/sdk', { name: '@aonida/sdk', peerDependencies: { modules: 'workspace:*' } })
    expect(check).toThrow(/SDK depends on workspace package/)
    write('packages/sdk', { name: '@aonida/sdk' })
    write('packages/new', { name: 'new', optionalDependencies: { client: 'workspace:*' } })
    expect(check).toThrow(/depends on application/)
    write('packages/new', { name: 'new', dependencies: { modules: 'workspace:*' } })
    write('packages/modules', { name: 'modules', dependencies: { new: 'workspace:*' } })
    expect(check).toThrow(/Circular workspace dependency/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
