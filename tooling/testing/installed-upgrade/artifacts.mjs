import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

export const previous = '9a53cfe4a5e0e747ca9a0e900e463ef5e5a07010'
export const candidate = 'f8a0be14ba774efc2d494d7bdc194567b8ce392a'
export const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export function command(cwd, executable, args, environment = {}) {
  return execFileSync(executable, args, {
    cwd, timeout: 300_000, maxBuffer: 16 << 20, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, CI: '1', HOME: cwd, ...environment },
  })
}

export async function pack(directory, file) {
  command(directory, 'bun', ['pm', 'pack', '--ignore-scripts', '--filename', file])
  const content = entry => execFileSync('tar', ['-xOf', file, 'package/' + entry], { maxBuffer: 16 << 20 })
  const manifest = JSON.parse(content('package.json'))
  const extracted = file + '.contents'
  await mkdir(extracted)
  command(directory, 'tar', ['-xf', file, '-C', extracted])
  const contents = join(extracted, 'package')
  const files = (await readdir(contents, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(contents.length + 1)).sort()
  assert.ok(files.some(file => file !== 'package.json' && !file.endsWith(sep + 'package.json')), 'Empty packed artifact')
  return { name: manifest.name, version: manifest.version, file, sha256: digest(await readFile(file)),
    files, contentDigest: await installedDigest(contents, files) }
}

async function installedDigest(directory, files) {
  const hash = createHash('sha256')
  for (const file of files) hash.update(JSON.stringify([file, digest(await readFile(join(directory, file)))]))
  return hash.digest('hex')
}

export async function buildArtifacts(root, directory, revision) {
  assert.ok([previous, candidate].includes(revision), 'Expected a pinned pre-release revision')
  const source = join(directory, 'source')
  await mkdir(source, { recursive: true })
  const archive = join(directory, 'source.tar')
  command(root, 'git', ['archive', revision, '-o', archive])
  command(directory, 'tar', ['-xf', archive, '-C', source])
  command(source, 'bun', ['install', '--frozen-lockfile'])
  command(source, 'bun', ['run', 'build:packages'])
  return packBuilt(source, directory, revision)
}

export async function packBuilt(source, directory, revision) {
  await mkdir(directory, { recursive: true })
  const packages = []
  for (const name of ['aonida', 'sdk'])
    packages.push(await pack(join(source, 'packages', name), join(directory, name + '.tgz')))
  await cp(join(source, 'packages/create-aonida/starter/migrations'), join(directory, 'migrations'), { recursive: true })
  const result = { revision, packages }
  await writeFile(join(directory, 'artifacts.json'), JSON.stringify(result))
  return result
}

export async function install(consumer, artifacts, module) {
  const path = join(consumer, 'package.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  const packages = [...artifacts.packages, module]
  for (const item of packages) {
    assert.equal(digest(await readFile(item.file)), item.sha256)
    manifest.dependencies[item.name] = 'file:' + item.file
  }
  await writeFile(path, JSON.stringify(manifest, null, 2) + '\n')
  command(consumer, 'bun', ['install', '--ignore-scripts'], {
    BUN_INSTALL_CACHE_DIR: resolve(consumer, '../cache', artifacts.revision),
  })
  const installed = []
  for (const item of packages) {
    const directory = join(consumer, 'node_modules', item.name)
    assert.ok((await realpath(directory)).startsWith(join(consumer, 'node_modules') + sep))
    const actual = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
    assert.equal(actual.name, item.name)
    assert.equal(actual.version, item.version)
    assert.equal(await installedDigest(directory, item.files), item.contentDigest)
    installed.push({ name: item.name, version: item.version, sha256: item.sha256, contentDigest: item.contentDigest })
  }
  return { revision: artifacts.revision, installed, lock: digest(await readFile(join(consumer, 'bun.lock'))) }
}
