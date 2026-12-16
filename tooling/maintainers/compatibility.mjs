// Strict private freeze check against a separately built and trusted Git revision.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const [directory, revision] = process.argv.slice(2)
assert.match(revision, /^[a-f0-9]{40}$/)
const baseline = realpathSync(directory)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
assert.notEqual(baseline, realpathSync('.'))
assert.notEqual(revision, git('rev-parse', 'HEAD'))
assert.equal(git('-C', baseline, 'rev-parse', 'HEAD'), revision)
assert.equal(git('-C', baseline, 'status', '--porcelain'), '', 'Expected a clean baseline checkout')
const read = (root, file) => readFileSync(join(root, file), 'utf8')
function inventory(root, dir) {
  const names = readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
  const files = names
    .filter((f) => f.isFile() && (dir.includes('create-aonida') || /\.d\.[cm]?ts$/.test(f.name)))
    .map((f) => join(f.parentPath, f.name).slice(join(root, dir).length + 1))
    .sort()
  assert.ok(files.length, 'Build ' + dir + ' first')
  return files
}
for (const pkg of ['aonida', 'sdk', 'create-aonida']) {
  const dir = 'packages/' + pkg
  const files = (root) => inventory(root, dir + '/dist')
  const current = files(process.cwd())
  assert.deepEqual(current, files(baseline), pkg + ' declaration or template inventory changed')
  for (const name of [
    'package.json',
    ...current.map((n) => 'dist/' + n),
    ...(pkg === 'create-aonida' ? ['create.js'] : []),
  ]) {
    const file = dir + '/' + name
    assert.ok(read(baseline, file) === read('.', file), 'Review contract drift in ' + file)
  }
  console.log(pkg, current.length, 'matching declarations or starter files')
}
