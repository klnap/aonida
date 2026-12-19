// Local qualification only. Use integrated Stage 15.3 including the approved revision scope removal in a5632ba.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const path = 'docs/management-openapi.json'
const baseline = 'b989b195c44ba43b5c71f5fa4bc5919299316d51'
const base = JSON.parse(
  execFileSync('git', ['show', baseline + ':' + path], { maxBuffer: 8 * 1024 * 1024 }),
)
const candidate = JSON.parse(readFileSync(path, 'utf8'))
const dir = mkdtempSync(join(tmpdir(), 'management-contract-'))
const operations = Object.entries(base.paths).flatMap(([route, item]) =>
  Object.entries(item)
    .filter(([, op]) => op.operationId)
    .map(([method, op]) => ({ route, method, id: op.operationId })),
)
assert.equal(operations.length, 146)

function changes(next) {
  writeFileSync(join(dir, 'next.json'), JSON.stringify(next))
  const result = spawnSync(
    'oasdiff',
    ['breaking', '--allow-external-refs=false', '--fail-on', 'WARN', 'base.json', 'next.json'],
    { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } },
  )
  if (result.error) throw result.error
  if ((result.status !== 0 && result.status !== 1) || result.stderr.trim())
    throw Error(result.stderr || 'oasdiff failed')
  const issues = []
  if (result.status === 1) {
    assert.ok(result.stdout.trim(), 'oasdiff failed without reporting a change')
    issues.push(result.stdout)
  }
  for (const { route, method, id } of operations) {
    if (next.paths[route]?.[method]?.operationId !== id)
      issues.push('Preserve ' + method + ' ' + route + ' (' + id + ')')
  }
  return issues
}
try {
  writeFileSync(join(dir, 'base.json'), JSON.stringify(base))
  if (process.argv.includes('--self-test')) {
    const cases = {
      removal: (doc) => delete doc.paths[operations[0].route][operations[0].method],
      rename: (doc) =>
        (doc.paths[operations[0].route][operations[0].method].operationId = 'renamed'),
      response: (doc) => {
        const profile = doc.components.schemas.AccountProfileResponse.properties.profile
        delete profile.properties.email
        profile.required = profile.required.filter((key) => key !== 'email')
      },
      type: (doc) =>
        (doc.components.schemas.AccountProfileResponse.properties.profile.properties.email.type =
          'integer'),
      required: (doc) => doc.components.schemas.RoleCreateInput.required.push('description'),
      enum: (doc) => doc.components.schemas.LocaleCreateInput.properties.direction.enum.pop(),
      closedResponse: (doc) => {
        doc.components.schemas.DiagnosticsResponse.properties.components.properties.cache = {
          type: 'object',
        }
      },
      additive: (doc) =>
        (doc.components.schemas.RoleCreateInput.properties.label = { type: 'string' }),
    }
    for (const [name, modify] of Object.entries(cases)) {
      const fixture = structuredClone(base)
      modify(fixture)
      const issues = changes(fixture)
      assert.equal(issues.length > 0, name !== 'additive', name + ' ' + issues.join('\n'))
      console.log(name, issues.length ? 'rejected' : 'compatible')
    }
  }
  const issues = changes(candidate)
  if (issues.length) throw Error(issues.join('\n'))
  console.log('Compatible with', baseline)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
