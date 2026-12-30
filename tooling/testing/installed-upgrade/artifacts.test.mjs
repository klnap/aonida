import { test, expect } from 'vite-plus/test'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { install, pack } from './artifacts.mjs'

test('same-version archives replace the installed implementation and detect corrupt input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-installed-versions-'))
  try {
    async function fixture(name, value) {
      const source = join(root, value)
      await mkdir(source)
      await writeFile(join(source, 'package.json'), JSON.stringify({ name, version: '0.1.0', main: 'index.js' }))
      await writeFile(join(source, 'index.js'), 'module.exports = require("./value.js")')
      await writeFile(join(source, 'value.js'), 'module.exports = "' + value + '"')
      return pack(source, join(root, value + '.tgz'))
    }
    const a = await fixture('example-host', 'previous')
    const b = await fixture('example-host', 'candidate')
    const source = join(root, 'candidate')
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: b.name, version: b.version, main: 'value.js' }))
    const redirected = await pack(source, join(root, 'redirected.tgz'))
    expect(redirected.contentDigest).not.toBe(b.contentDigest)
    const module = await fixture('example-module', 'stable')
    const consumer = join(root, 'consumer')
    await mkdir(consumer)
    await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, dependencies: {} }))
    const before = await install(consumer, { revision: 'previous', packages: [a] }, module)
    const after = await install(consumer, { revision: 'candidate', packages: [b] }, module)
    expect(after.installed[1]).toEqual(before.installed[1])
    expect(after.installed[0].contentDigest).not.toBe(before.installed[0].contentDigest)
    expect(await readFile(join(consumer, 'node_modules/example-host/value.js'), 'utf8')).toContain('candidate')
    await writeFile(b.file, 'invalid')
    await expect(install(consumer, { revision: 'candidate', packages: [b] }, module)).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})
