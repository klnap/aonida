import assert from 'node:assert/strict'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { candidate, digest, previous } from './artifacts.mjs'

// Reviewed local packBuilt manifests, including archive hashes and installed file lists.
// Only the absolute output directory is omitted from the pin.
const pins = {
  [previous]: 'a678e5dde1fefcf403532adce80ec24b2bd53e0e9ef6451a7286e07754e01322',
  [candidate]: 'b68d1532e927d8784dc0b79a3c9149a0db15764c1b0bede6bf72a27c5304814f',
}

async function localFile(path) {
  assert.ok(
    (await lstat(path)).isFile() && (await realpath(path)) === path,
    'Expected a local regular file',
  )
  return readFile(path)
}

export async function trustedBuilds(directory, trust) {
  assert.equal(trust, '1', 'Set AONIDA_UPGRADE_TRUST_LOCAL_BUILDS=1 only for your own local builds')
  const builds = []
  for (const revision of [previous, candidate]) {
    const root = join(directory, revision)
    assert.equal(await realpath(root), root, 'Expected a canonical pinned revision directory')
    const manifest = JSON.parse(await localFile(join(root, 'artifacts.json')))
    assert.equal(manifest.revision, revision)
    const names = ['aonida.tgz', 'sdk.tgz']
    assert.deepEqual(
      manifest.packages.map((item) => item.file),
      names.map((name) => join(root, name)),
      'Expected archives inside the pinned revision directory',
    )
    for (const item of manifest.packages) {
      assert.equal(digest(await localFile(item.file)), item.sha256, 'Archive digest mismatch')
    }
    const packages = manifest.packages.map((item, index) => ({ ...item, file: names[index] }))
    assert.equal(
      digest(JSON.stringify({ ...manifest, packages })),
      pins[revision],
      'Unreviewed build manifest',
    )
    builds.push(manifest)
  }
  const migrations = join(directory, previous, 'migrations')
  const orm = join(migrations, 'orm')
  assert.equal(await realpath(orm), orm, 'Expected local starter migrations')
  const files = (await readdir(orm)).sort()
  const history = await Promise.all(
    files.map(async (name) => [name, digest(await localFile(join(orm, name)))]),
  )
  assert.equal(
    digest(JSON.stringify(history)),
    'a208b0f2003a7e56d2eacafa5c6476ed52943950f60287629fbdaeb81eeadcb6',
  )
  return builds
}
