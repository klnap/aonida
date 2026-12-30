import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { compareArtifact, inspectArtifact } from './generated-artifact.js'

test('compares bytes without trusting a marker or following an output symlink', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-artifact-'))
  const path = join(root, 'types.ts')
  const compare = async () => (await compareArtifact(path, await inspectArtifact(path), 'expected')).status
  try {
    expect(await compare()).toBe('missing')
    await writeFile(path, 'edited')
    expect(await compare()).toBe('different')
    const before = await inspectArtifact(path)
    await writeFile(path, 'expected')
    expect((await compareArtifact(path, before, 'expected')).status).toBe('changed-during-inspection')
    expect(await compare()).toBe('current')
    await rm(path)
    await symlink('missing', path)
    expect(await compare()).toBe('unmanaged')
  } finally { await rm(root, { force: true, recursive: true }) }
})
