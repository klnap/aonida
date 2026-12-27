import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'

const workflow = JSON.parse(
  execFileSync(
    'bun',
    ['-e', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'],
    {
      input: readFileSync(new URL('../../.github/workflows/quality.yml', import.meta.url)),
    },
  ),
)
const { quality, ...jobs } = workflow.jobs
const commands = Object.values(jobs).flatMap(({ steps }) => steps.map((step) => step.run))

test('the monitored check requires every job and retains the offline gates on PRs and main', () => {
  expect(workflow.name).toBe('Quality gates')
  for (const event of ['push', 'pull_request'])
    expect(workflow.on[event].branches).toEqual(['main'])
  expect(quality.if).toBe('always()')
  expect(quality.needs.toSorted()).toEqual(Object.keys(jobs).sort())
  const scripts = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url))).scripts
  for (const gate of [...scripts['check:ci'].split(' && '), 'bun run check:integration-audit'])
    expect(commands.filter((run) => run === gate)).toHaveLength(1)
  expect(commands).toContain('bun run test:migrations')
  expect(commands.some((run) => run?.includes('bun run test:consumer'))).toBe(true)
  expect(jobs.audit.needs).toBeUndefined()
  expect(jobs.build.needs).toBeUndefined()
})

test('the aggregate check rejects failed, skipped, cancelled and unconfirmed results', () => {
  const results = Object.fromEntries(quality.needs.map((job) => [job, { result: 'success' }]))
  const accepted = () =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', quality.steps[0].run], {
      env: { PATH: process.env.PATH, RESULTS: JSON.stringify(results) },
    }).status === 0
  expect(accepted()).toBe(false)
  results.build.outputs = { consumers: 'true' }
  expect(accepted()).toBe(true)
  for (const job of quality.needs) {
    results[job].result = 'failure'
    expect(accepted()).toBe(false)
    results[job].result = 'success'
  }
  results.consumers.result = 'skipped'
  expect(accepted()).toBe(false)
  results.build.outputs.consumers = 'false'
  expect(accepted()).toBe(true)
  results.postgres.result = 'cancelled'
  expect(accepted()).toBe(false)
  results.postgres.result = 'skipped'
  expect(accepted()).toBe(false)
})

test('shards cover the full suite and service jobs target disposable loopback databases', () => {
  const shards = jobs.postgres.strategy.matrix.shard
  expect(shards).toEqual(Array.from(shards, (_, index) => index + 1))
  expect(jobs.postgres.strategy['fail-fast']).toBe(false)
  for (const job of [jobs.postgres, jobs.integration]) {
    expect(job.services.postgres.image).toMatch(/^postgres:/)
    const admin = new URL(job.env.AONIDA_TEST_POSTGRES_ADMIN_URL)
    expect(admin.hostname).toBe('127.0.0.1')
    expect(admin.pathname).toBe('/postgres')
    expect(job.needs).toBe('build')
  }
})

test('the isolated audit uses an external approval and cannot ignore failures', () => {
  const gate = jobs.audit.steps.at(-1)
  expect(gate.env.APPROVED_POLICY_SHA256).toBe('${{ vars.APPROVED_POLICY_SHA256 }}')
  expect(gate.run).toBe('bun run check:integration-audit')
  expect(gate.if).toBeUndefined()
  expect(JSON.stringify(jobs.audit)).not.toContain('continue-on-error')
})
