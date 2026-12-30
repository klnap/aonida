import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { digest, previous } from './artifacts.mjs'
import { trustedBuilds } from './trusted.mjs'

test('local builds require explicit trust before reading manifests', async () => {
  await expect(trustedBuilds('/missing')).rejects.toThrow('AONIDA_UPGRADE_TRUST_LOCAL_BUILDS')
})

test('rejects external archives, symlink escapes and replacement manifests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'upgrade-trust-'))
  try {
    const root = join(directory, previous)
    await mkdir(root)
    const outside = join(directory, 'outside.tgz')
    const archive = join(root, 'aonida.tgz')
    const sdk = join(root, 'sdk.tgz')
    const save = (file) =>
      writeFile(
        join(root, 'artifacts.json'),
        JSON.stringify({
          revision: previous,
          packages: [file, sdk].map((file) => ({ file, sha256: digest('replacement') })),
        }),
      )
    await writeFile(outside, 'replacement')
    await writeFile(sdk, 'replacement')
    await save(outside)
    await expect(trustedBuilds(directory, '1')).rejects.toThrow('inside the pinned revision')
    await save(archive)
    await symlink(outside, archive)
    await expect(trustedBuilds(directory, '1')).rejects.toThrow('local regular file')
    await rm(archive)
    await writeFile(archive, 'replacement')
    await expect(trustedBuilds(directory, '1')).rejects.toThrow('Unreviewed build manifest')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
