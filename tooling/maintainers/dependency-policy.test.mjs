import { readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'
import { evaluate, parseAudit } from './dependency-policy.ts'

const raw = (report, status = 1) => ({ status, stdout: JSON.stringify(report), stderr: '' })
const item = (id, severity = 'high') => ({
  id: 1,
  title: 'Test advisory',
  severity,
  vulnerable_versions: '<4.1.0',
  url: 'https://github.com/advisories/' + id,
})
const advisory = 'GHSA-42h4-gpjh-8xhf'

test('both graphs block every High and Critical, including previously exempt findings', () => {
  const findings = parseAudit(
    raw({
      domutils: [item(advisory), item(advisory, 'critical')],
      other: [item(advisory, 'high'), item(advisory, 'low'), item(advisory, 'moderate')],
    }),
  )
  expect(evaluate(findings)).toEqual(findings.slice(0, 3))
  expect(evaluate([])).toEqual([])
})

test('errors, incomplete findings and unfamiliar responses fail closed', () => {
  expect(parseAudit(raw({}, 0))).toEqual([])
  for (const invalid of [
    raw({}),
    raw({}, null),
    raw([], 0),
    raw({ error: 'unavailable' }),
    raw({ a: [] }),
    raw({ a: [{}] }),
    raw({ a: [item(advisory, 'unknown')] }),
    raw({ a: [item(advisory)] }, 0),
    { ...raw({}, 0), stderr: 'timeout' },
    { ...raw({}, 0), stdout: '' },
  ])
    expect(() => parseAudit(invalid)).toThrow()
})

test('all publishable workspaces enforce the strict release entry point', () => {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
  expect(scripts['check:release']).toMatch(/^bun run check:dependencies && bun run check:ci &&/)
  expect(scripts['check:release']).toMatch(/bun run test:consumer --release$/)
  expect(scripts['check:dependencies']).toBe(
    'node tooling/maintainers/dependency-policy.ts release',
  )
  for (const dir of ['aonida', 'sdk', 'create-aonida']) {
    const pkg = JSON.parse(readFileSync('packages/' + dir + '/package.json', 'utf8'))
    expect(pkg.scripts.prepublishOnly).toBe('cd ../.. && bun run check:release')
  }
})

test('the isolated audit invokes the policy directly for both locked graphs', () => {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
  expect(scripts['check:integration-audit']).toBe(
    'node tooling/maintainers/dependency-policy.ts integration',
  )
})
