import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vite-plus/test'
import { auditConsumer } from './consumer-audit.mjs'

const report = {
  example: [{
    title: 'Fixture advisory', severity: 'moderate', vulnerable_versions: '<2',
    url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
  }],
}

test.each([
  [report, {}, false],
  [{}, report, false],
  [report, report, true],
  [{}, {}, true],
  [report, '{', false],
])('requires consistent npm and Bun findings, case %#', async (npm, bun, passed) => {
  const cwd = mkdtempSync(join(tmpdir(), 'consumer-audit-'))
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(npm))
  try {
    mkdirSync(join(cwd, 'node_modules/example'), { recursive: true })
    writeFileSync(join(cwd, 'node_modules/example/package.json'), JSON.stringify({ name: 'example', version: '1.0.0' }))
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ dependencies: { example: '1.0.0' } }))
    writeFileSync(join(cwd, 'bun.lock'), 'fixture')
    const stdout = typeof bun === 'string' ? bun : JSON.stringify(bun)
    writeFileSync(join(cwd, 'bun'), `#!/bin/sh\necho '${stdout}'\nexit ${bun.example ? 1 : 0}\n`, { mode: 0o700 })
    const result = await auditConsumer('bun', { cwd, env: { PATH: cwd } }, new Map(), new Set(['example']), '1.0.0')
    expect(result.passed).toBe(passed)
    if (typeof bun === 'string') {
      expect(result.decisions).toMatchObject([
        { source: 'npm-bulk', decision: 'pass' },
        { source: 'bun', decision: 'unverified', reasons: ['AUDIT_REPORT_INVALID'] },
      ])
    } else if (!passed) expect(result.decisions).toContainEqual({
      decision: 'unverified', reasons: ['AUDIT_SOURCE_CONTRADICTION'],
    })
  } finally {
    fetch.mockRestore()
    rmSync(cwd, { recursive: true, force: true })
  }
})
