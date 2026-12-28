import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'

function* expand(pattern, target, files) {
  const conditions = typeof target === 'string' ? { default: target } : target
  const runtime = conditions.import ?? conditions.default
  if (!pattern.includes('*')) {
    yield [pattern, runtime, conditions.types]
    return
  }
  const [prefix, suffix] = runtime.split('*')
  for (const file of files) {
    if (!file.startsWith(prefix) || !file.endsWith(suffix)) continue
    const key = file.slice(prefix.length, file.length - suffix.length)
    yield [pattern.replace('*', key), file, conditions.types.replace('*', key)]
  }
}

export async function installedExports({ cwd, env }) {
  const rows = {}
  await assert.rejects(access(join(cwd, 'node_modules/sharp')), { code: 'ENOENT' })
  const probe = join(cwd, 'resolve-exports.mjs')
  const containing = join(cwd, 'consumer.mts')
  for (const name of ['aonida', '@aonida/sdk']) {
    const root = await realpath(join(cwd, 'node_modules', name))
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    if (name === '@aonida/sdk') {
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'])
        assert.deepEqual(Object.keys(manifest[field] ?? {}), [], field)
    }
    const files = (await readdir(join(root, 'dist'), { recursive: true }))
      .map(path => './dist/' + path.split(sep).join('/')).sort()
    for (const [pattern, target] of Object.entries(manifest.exports)) {
      for (const [key, runtime, types] of expand(pattern, target, files)) {
        const specifier = name + key.slice(1)
        const audience = pattern.includes('*') || /^\.\/(internal|database\/postgres\/|dashboard\/modules\/)/.test(pattern)
          ? 'compatibility' : types ? 'author' : 'asset'
        await access(join(root, runtime))
        const row = { version: manifest.version, audience, runtime, types }
        if (types) {
          const result = ts.resolveModuleName(specifier, containing, {
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
          }, ts.sys, undefined, undefined, ts.ModuleKind.ESNext)
          assert.equal(result.resolvedModule?.resolvedFileName, join(root, types), specifier)
        }
        rows[specifier] = row
      }
    }
  }
  await writeFile(probe, `
    import { fileURLToPath } from 'node:url'
    import { realpathSync } from 'node:fs'
    import { createServerMediaProcessor } from 'aonida/media/server-processing'
    if (typeof createServerMediaProcessor !== 'function') throw Error('Missing media processor')
    const keys = ${JSON.stringify(Object.keys(rows))}
    console.log(JSON.stringify(keys.map(key => realpathSync(fileURLToPath(import.meta.resolve(key))))))
  `)
  for (const engine of ['node', 'bun']) {
    const paths = JSON.parse(execFileSync(engine, [probe], { cwd, env, encoding: 'utf8' }))
    for (const [specifier, row] of Object.entries(rows)) {
      const root = await realpath(join(cwd, 'node_modules', specifier.startsWith('@') ? '@aonida/sdk' : 'aonida'))
      row[engine] = './' + relative(root, paths.shift()).split(sep).join('/')
      assert.equal(row[engine], row.runtime, specifier)
    }
  }
  await writeFile(join(cwd, 'installed-exports.json'), JSON.stringify(rows, null, 2))
  console.log('Verified installed export conditions for', Object.keys(rows).length, 'subpaths')
}
