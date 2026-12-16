// Run with Bun on reviewed, generated migration classes only. Import executes project code.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const binary = process.env.SQUAWK ?? 'squawk'
const paths = process.argv.slice(2)
assert.ok(paths.length, 'Pass the new generated migration file(s) in execution order')
assert.equal(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), 'squawk 2.75.0')
for (const path of paths) {
  const module = await import(pathToFileURL(resolve(path)).href)
  const classes = Object.values(module).filter((value) => typeof value === 'function')
  assert.equal(classes.length, 1, 'Expected one exported migration class in ' + path)
  const migration = new classes[0]()
  assert.equal(migration.isTransactional(), true, 'Review non-transactional migrations separately')
  await migration.up()
  const sql = migration.getQueries()
  assert.ok(
    sql.length && sql.every((q) => typeof q === 'string' && q.trim()),
    'Expected emitted SQL in ' + path,
  )
  // Generated integer versions and deployment-specific timeouts require separate review.
  const result = spawnSync(
    binary,
    [
      '--pg-version=18.0',
      '--assume-in-transaction',
      '--reporter=gcc',
      '--exclude=prefer-bigint-over-int',
      '--exclude=require-lock-timeout',
      '--exclude=require-statement-timeout',
      '--stdin-filepath',
      path + '.sql',
    ],
    {
      input: sql.map((q) => (q.trimEnd().endsWith(';') ? q : q + ';')).join('\n'),
      stdio: ['pipe', 'inherit', 'inherit'],
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = 1
  console.log(path, sql.length, 'statements')
}
