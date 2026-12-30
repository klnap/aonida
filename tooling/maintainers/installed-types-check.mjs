import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function snapshot(directories) {
  const files = {}
  for (const directory of directories) {
    for (const name of await readdir(directory, { recursive: true })) {
      const path = join(directory, name)
      const info = await stat(path, { bigint: true })
      if (info.isFile()) files[path] = [
        info.size, info.mtimeNs, info.ino, createHash('sha256').update(await readFile(path)).digest('hex'),
      ]
    }
  }
  return files
}

export async function installedTypesCheck(cli, options) {
  const starter = options.cwd
  const frontend = join(starter, '../frontend')
  await mkdir(frontend)
  const directories = [starter, frontend]
  const model = join(starter, 'src/models/article.many.ts')
  const source = await readFile(model, 'utf8')
  const changed = source.replace('summary:', 'description:')
  assert.notEqual(changed, source)
  const generate = file => run(cli, ['types:generate', file], options)
  async function check(file, status) {
    const before = await snapshot(directories)
    const events = []
    const watchers = directories.map(directory => watch(directory, { recursive: true }, (event, name) => events.push([event, name])))
    try {
      const result = await run(cli, ['types:generate', file, '--check', '--json'], options).catch(error => error)
      assert.equal(result.code ?? 0, status === 'current' ? 0 : 1, result.stderr)
      const report = JSON.parse(result.stdout)
      assert.equal(report.status, status, result.stdout)
      assert.equal(report.artifact, file)
      assert.deepEqual(await snapshot(directories), before)
      assert.deepEqual(events, [])
      return result.stdout
    } finally {
      for (const watcher of watchers) watcher.close()
    }
  }
  for (const file of ['content.generated.ts', '../frontend/content.generated.ts']) {
    await check(file, 'missing')
    await generate(file)
    assert.equal(await check(file, 'current'), await check(file, 'current'))
    const generated = await snapshot(directories)
    await generate(file)
    assert.deepEqual(await snapshot(directories), generated)
    await writeFile(model, changed)
    assert.equal(await check(file, 'different'), await check(file, 'different'))
    await generate(file)
    await check(file, 'current')
    await writeFile(join(starter, file), 'throw new Error("never execute generated output")')
    await check(file, 'different')
    await writeFile(model, source)
    await generate(file)
    await check(file, 'current')
  }
  await writeFile(join(starter, '.aonida/i18n-server.ts'), '// edited catalogue')
  await check('content.generated.ts', 'current')
  await writeFile(model, 'export default missingModel')
  await check('content.generated.ts', 'unavailable')
  await writeFile(model, source)
  await generate('content.generated.ts')
  await writeFile(join(frontend, 'consumer.mts'), `import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'
const client = createClient<ContentSchema>({ url: 'http://localhost:4321', locale: 'en' })
await client.find({ model: 'article', select: { summary: true } })
`)
}
