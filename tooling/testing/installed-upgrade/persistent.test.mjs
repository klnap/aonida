import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test } from 'vite-plus/test'
import { previous } from './artifacts.mjs'
import { trustedBuilds } from './trusted.mjs'
import { rehearseCatalog } from './persistent.mjs'

// Supply both trusted local packBuilt outputs and an empty aonida_test_<32 hex>
// database. Discard the entire disposable cluster after the run.
const directory = process.env.AONIDA_UPGRADE_DIRECTORY
const source = process.env.AONIDA_UPGRADE_DATABASE_URL
const enabled = directory !== undefined || source !== undefined

test.skipIf(!enabled)(
  'persistent catalog upgrade (requires AONIDA_UPGRADE_DIRECTORY, AONIDA_UPGRADE_DATABASE_URL and AONIDA_UPGRADE_TRUST_LOCAL_BUILDS=1)',
  async () => {
    assert.ok(directory && isAbsolute(directory), 'Supply an absolute AONIDA_UPGRADE_DIRECTORY')
    assert.ok(source, 'Supply a disposable AONIDA_UPGRADE_DATABASE_URL')
    const [a, b] = await trustedBuilds(directory, process.env.AONIDA_UPGRADE_TRUST_LOCAL_BUILDS)
    const scratch = await mkdtemp(join(tmpdir(), 'aonida-upgrade-'))
    try {
      const migrations = join(previous, 'migrations', 'orm')
      await cp(join(directory, migrations), join(scratch, migrations), { recursive: true })
      console.log(JSON.stringify(await rehearseCatalog(scratch, a, b, source)))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  },
  300_000,
)
