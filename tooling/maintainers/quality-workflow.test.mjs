import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  expect(workflow.on.merge_group.types).toEqual(['checks_requested'])
  expect(workflow.concurrency['cancel-in-progress']).toBe("${{ github.event_name == 'pull_request' }}")
  expect(workflow.concurrency.group).toContain('github.event.pull_request.number || github.run_id')
  expect(quality.if).toBe('always()')
  expect(quality.needs.toSorted()).toEqual(Object.keys(jobs).sort())
  const scripts = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url))).scripts
  for (const gate of [
    ...scripts['check:ci'].split(' && ').filter((command) => command !== 'bun run typecheck'),
    'bun run typecheck:prepare',
    'bun run typecheck:built',
    'node tooling/maintainers/dependency-policy.ts integration',
  ])
    expect(commands.filter((run) => run === gate)).toHaveLength(1)
  expect(scripts.typecheck).toBe('bun run typecheck:prepare && bun run typecheck:built')
  expect(scripts['typecheck:prepare']).toBe(
    'bun run build && bun run --filter @aonida/playground content:typegen',
  )
  expect(scripts['typecheck:built'].split(' && ')).toEqual([
    'bun run --filter @aonida/sdk typecheck',
    'tsc -p apps/playground/tsconfig.json --noEmit',
    'bun run --filter @aonida/modules typecheck',
    'tsc -p packages/aonida/tsconfig.consumer.json',
    'tsc -p packages/aonida/tsconfig.registered.json',
    'bun run --filter @aonida/web typecheck',
  ])
  expect(commands).toContain('bun run test:migrations')
  expect(commands.some((run) => run?.includes('bun run test:consumer'))).toBe(true)
  expect(jobs.audit.needs).toBeUndefined()
  expect(jobs.build.needs).toBeUndefined()
  for (const job of [
    jobs.contracts,
    jobs.unit,
    jobs.postgres,
    jobs.integration,
    jobs.browser,
    jobs.consumers,
  ])
    expect(job.needs).toBe('build')
  expect(jobs.contracts.steps.at(-1)).toEqual({ run: 'bun run typecheck:built' })
  const build = jobs.build.steps
  const tooling = build.findIndex((step) => step.run === 'bun run check:tooling')
  const prepare = build.findIndex((step) => step.run === 'bun run typecheck:prepare')
  const archive = build.findIndex((step) => step.run?.includes('tar -cf'))
  const upload = build.findIndex((step) => step.uses?.startsWith('actions/upload-artifact@'))
  expect(tooling).toBeGreaterThanOrEqual(0)
  expect(tooling).toBeLessThan(prepare)
  expect(prepare).toBeGreaterThanOrEqual(0)
  expect(archive).toBeGreaterThan(prepare)
  expect(upload).toBeGreaterThan(archive)
  expect(build[archive].run).toContain('apps/playground/.generated')
  const toolingLint = build.find((step) => step.name === 'Lint changed tooling outside Nx projects')
  expect(toolingLint.env.BASE_SHA).toBe('${{ steps.range.outputs.base }}')
  expect(toolingLint.run).toContain('git diff --name-only -z "$BASE_SHA" HEAD -- tooling')
  expect(toolingLint.run).toContain('node_modules/.bin/vp lint')
  expect(toolingLint.run).toContain('bash -n')
  expect(workflow.permissions).toEqual({ contents: 'read' })
  for (const job of [jobs.build, jobs.contracts]) {
    expect(job.if).toBeUndefined()
    expect(JSON.stringify(job)).not.toContain('continue-on-error')
  }
})

test('Bun download caches restore compatible main entries and only trusted main saves', () => {
  const action = JSON.parse(
    execFileSync(
      'bun',
      ['-e', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'],
      {
        input: readFileSync(new URL('../../.github/actions/workspace/action.yml', import.meta.url)),
      },
    ),
  )
  const steps = action.runs.steps
  const restore = steps.find((step) => step.uses?.includes('actions/cache/restore@'))
  const save = steps.find((step) => step.uses?.includes('actions/cache/save@'))
  expect(restore.with.path).toBe('~/.bun/install/cache')
  const prefix =
    "bun-v2-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('bunfig.toml', 'package.json') }}-"
  expect(restore.with.key).toBe(prefix + "${{ hashFiles('bun.lock') }}")
  expect(restore.with['restore-keys'].trim()).toBe(prefix)
  expect(save.if).toContain("steps.downloads.outputs.cache-hit != 'true'")
  expect(save.if).toContain("github.event_name == 'push'")
  expect(save.if).toContain("github.ref == 'refs/heads/main'")
  expect(save.if).toContain("inputs.build == 'false'")
  expect(save.with.key).toBe('${{ steps.downloads.outputs.cache-primary-key }}')
  expect(steps.find((step) => step.run?.includes('bun install')).run).toContain(
    'bun install --frozen-lockfile --ignore-scripts',
  )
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
    const saved = results[job]
    delete results[job]
    expect(accepted()).toBe(false)
    results[job] = saved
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
  results.postgres.result = 'success'
  results.browser.result = 'skipped'
  expect(accepted()).toBe(false)
  results.browser.result = 'failure'
  expect(accepted()).toBe(false)
})

test('the browser gate runs in parallel, requires every browser suite, and preserves failure details', () => {
  expect(jobs.browser.needs).toBe('build')
  expect(jobs.browser.if).toBeUndefined()
  expect(jobs.browser['timeout-minutes']).toBe(30)
  expect(jobs.browser.steps.at(-1)).toEqual({
    name: 'Run the complete Chromium browser gate',
    run: 'bash tooling/maintainers/browser-checks.sh',
  })
  const script = readFileSync(new URL('./browser-checks.sh', import.meta.url), 'utf8')
  expect(
    spawnSync('bash', ['-n', new URL('./browser-checks.sh', import.meta.url).pathname]).status,
  ).toBe(0)
  for (const suite of [
    'dashboard-fields.test.mjs',
    'search-palette.test.mjs',
    'tag-picker.test.mjs',
    'reviewed-import-browser.test.mjs',
    'module-navigation.test.mjs',
  ])
    expect(script).toContain(suite)
  expect(script).toContain('AONIDA_MODULE_BROWSER_BUILD')
  expect(script).toContain('report.numPendingTests !== 0')
  expect(script).toContain("assertion.status === 'passed'")
  expect(script).toContain('tail -n 20 "$log"')
  expect(script).not.toContain('|| true')
})

test('the browser report validator rejects skipped and failed suites', () => {
  const root = mkdtempSync(join(tmpdir(), 'aonida-browser-report-'))
  const reportPath = join(root, 'report.json')
  const files = ['first.test.mjs', 'second.test.mjs']
  const check = (report) => {
    writeFileSync(reportPath, JSON.stringify(report))
    return spawnSync(
      'bash',
      ['tooling/maintainers/browser-checks.sh', '--validate-report', reportPath, ...files],
      { encoding: 'utf8' },
    )
  }
  const report = {
    success: true,
    numPassedTests: 2,
    numFailedTests: 0,
    numPendingTests: 0,
    testResults: files.map((name) => ({
      name: `/workspace/${name}`,
      status: 'passed',
      assertionResults: [{ title: 'browser journey', status: 'passed', failureMessages: [] }],
    })),
  }
  try {
    expect(check(report).status).toBe(0)
    const duplicate = structuredClone(report)
    duplicate.testResults[1].name = duplicate.testResults[0].name
    expect(check(duplicate).status).toBe(1)
    const skipped = structuredClone(report)
    skipped.numPassedTests = 1
    skipped.numPendingTests = 1
    skipped.testResults[1].status = 'pending'
    skipped.testResults[1].assertionResults[0].status = 'pending'
    expect(check(skipped).status).toBe(1)
    const failed = structuredClone(report)
    failed.success = false
    failed.numPassedTests = 1
    failed.numFailedTests = 1
    failed.testResults[1].status = 'failed'
    failed.testResults[1].assertionResults[0].status = 'failed'
    failed.testResults[1].assertionResults[0].failureMessages = ['expected browser state']
    expect(check(failed).status).toBe(1)
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})

test('shards cover the full suite and service jobs target disposable loopback databases', () => {
  const scripts = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url))).scripts
  expect(scripts('../../packages/aonida/package.json')['test:postgres']).toContain(
    'AONIDA_TEST_SERVICES=cache',
  )
  expect(scripts('../../package.json')['test:migrations']).toContain(
    'AONIDA_TEST_SERVICES=postgres',
  )
  expect(scripts('../../package.json')['test:runtime']).toContain('AONIDA_TEST_SERVICES=redis')
  expect(scripts('../../packages/modules/package.json')['test:integration']).toContain(
    'AONIDA_TEST_SERVICES=postgres',
  )
  expect(scripts('../../packages/providers/jobs/bullmq/package.json').test).toContain(
    'AONIDA_TEST_SERVICES=redis',
  )
  const shards = jobs.postgres.strategy.matrix.shard
  expect(shards).toEqual(Array.from(shards, (_, index) => index + 1))
  expect(jobs.postgres.strategy['fail-fast']).toBe(false)
  for (const job of [jobs.postgres, jobs.integration]) {
    expect(job.services?.postgres).toBeUndefined()
    expect(job.services?.redis).toBeUndefined()
    expect(job.services?.valkey).toBeUndefined()
    expect(job.env?.AONIDA_TEST_POSTGRES_ADMIN_URL).toBeUndefined()
    expect(job.needs).toBe('build')
  }
})

test('integration checks the standalone PostgreSQL runner after workspace setup', () => {
  const { steps } = jobs.integration
  const setup = steps.findIndex((step) => step.uses === './.github/actions/workspace')
  expect(setup).toBeGreaterThanOrEqual(0)
  expect(steps.slice(setup + 1)).toContainEqual({
    name: 'Smoke test the standalone PostgreSQL runner',
    run: 'docker info >/dev/null\nnode tooling/testing/run-services.mjs postgres bun apps/playground/scripts/schema-check.ts\n',
  })
})

test('required delivery runs exercise both Auth and queued notifications against Mailpit', () => {
  const { services, env, steps } = jobs.integration
  expect(services.mailpit.image).toMatch(/^axllent\/mailpit:/)
  expect(services.mailpit.ports).toEqual(['1025', '8025'])
  expect(env).toMatchObject({
    AONIDA_REQUIRE_MAILPIT: '1',
    MAILPIT_SMTP_HOST: '127.0.0.1',
  })
  const exports = steps.findIndex((step) => step.run?.includes('MAILPIT_SMTP_PORT='))
  expect(exports).toBeGreaterThanOrEqual(0)
  expect(steps[exports].run).toContain(
    'echo "MAILPIT_SMTP_PORT=${{ job.services.mailpit.ports[1025] }}" >> "$GITHUB_ENV"',
  )
  expect(steps[exports].run).toContain(
    'echo "MAILPIT_API_URL=http://127.0.0.1:${{ job.services.mailpit.ports[8025] }}" >> "$GITHUB_ENV"',
  )
  for (const run of ['bun run --filter @aonida/modules test:integration', 'bun run test:runtime']) {
    expect(steps.slice(exports + 1)).toContainEqual({
      if: "!cancelled() && steps.prepared.outcome == 'success'",
      run,
    })
  }
  for (const suite of [
    'packages/modules/auth/authentication-mailpit.integration.test.ts',
    'tests/integration/notification-mailpit.integration.test.ts',
  ]) {
    expect(readFileSync(new URL('../../' + suite, import.meta.url), 'utf8')).toContain(
      'mailpitSettings(skip)',
    )
  }
  const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)))
  expect(scripts['check:release']).toContain('AONIDA_REQUIRE_MAILPIT=1 bun run test:integration')
})

test('the isolated audit runs directly with read-only permissions and cannot ignore failures', () => {
  const trusted = jobs.audit.steps.at(-2)
  expect(trusted.if).toBe("github.event_name == 'pull_request'")
  expect(trusted.env.BASE_SHA).toBe('${{ github.event.pull_request.base.sha }}')
  expect(trusted.run).toContain('git show "$BASE_SHA:tooling/maintainers/dependency-policy.ts"')
  expect(trusted.run).toContain('node "$RUNNER_TEMP/base-policy.mts" release')
  expect(workflow.permissions).toEqual({ contents: 'read' })
  const group = jobs.audit.steps.at(-3)
  expect(group.if).toBe("github.event_name == 'merge_group'")
  expect(group.env.BASE_SHA).toBe('${{ github.event.merge_group.base_sha }}')
  expect(group.run).toBe(trusted.run)
  const gate = jobs.audit.steps.at(-1)
  expect(gate.env).toBeUndefined()
  expect(jobs.audit.permissions).toBeUndefined()
  expect(gate.run).toBe('node tooling/maintainers/dependency-policy.ts integration')
  expect(gate.if).toBeUndefined()
  expect(JSON.stringify(jobs.audit)).not.toContain('continue-on-error')
})

test('range discovery widens unknown bases and includes Nx controls in consumer scope', () => {
  const range = jobs.build.steps.find((step) => step.id === 'range').run.split('scan_dir=')[0]
  const preview = jobs.build.steps.find((step) => step.run?.includes('check:affected --plan'))
  expect(preview.run).toContain('range=(--full)')
  expect(preview.run).toContain('range=(--base="$BASE_SHA" --head=HEAD)')
  const lint = jobs.build.steps.find((step) => step.run?.includes('nx affected -t lint'))
  expect(lint.run).toContain('nx run-many -t lint')
  expect(lint.env.FULL).toBe('${{ steps.impact.outputs.full }}')
  expect(preview.env.BASE_SHA).toBe('${{ steps.range.outputs.base }}')
  const run = (base, file, fixture = '') =>
    execFileSync(
      'bash',
      [
        '-c',
        `
    set -eu
    dir=$(mktemp -d)
    trap 'rm -rf -- "$dir"' EXIT
    mkdir -p "$dir/.github"
    cp .github/consumer-inputs "$dir/.github/"
    cd "$dir"
    git init -q
    if [[ "$FIXTURE" != missing ]]; then git add -- .github/consumer-inputs; fi
    if [[ "$FIXTURE" == rename ]]; then
      mkdir -p packages/aonida/src
      echo change > packages/aonida/src/runtime.ts
      git add -- packages/aonida/src/runtime.ts
    fi
    git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm base --allow-empty
    mkdir -p "$(dirname "$FILE")"
    echo change > "$FILE"
    git add -- "$FILE"
    if [[ "$FIXTURE" == rename ]]; then git rm -q packages/aonida/src/runtime.ts; fi
    if [[ "$FIXTURE" == mixed ]]; then echo change > bun.lock; git add -- bun.lock; fi
    git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm change
    if [[ "$BASE_SHA" == valid ]]; then BASE_SHA=$(git rev-parse HEAD^); fi
    ${range}
    cat "$GITHUB_OUTPUT"
  `,
      ],
      {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: 'result', BASE_SHA: base, FILE: file, FIXTURE: fixture },
      },
    )
  for (const fixture of ['missing', 'mixed', 'rename'])
    expect(run('valid', 'packages/aonida/postgres-test/example.test.ts', fixture)).toContain('consumers=true')
  for (const suffix of ['ts', 'mjs'])
    expect(run('valid', 'packages/aonida/postgres-test/example.test.' + suffix)).toContain('consumers=false')
  expect(run('valid', 'README.md')).toContain('consumers=false')
  for (const file of [
    'packages/aonida/postgres-test/example.ts',
    'packages/aonida/postgres-test/sub/example.test.ts',
    'packages/aonida/src/example.test.ts',
    'packages/aonida/consumer-test/example.test.ts',
    '.github/consumer-inputs',
    'apps/web/project.json',
    'nx.json',
    'tooling/maintainers/workspace-build.mjs',
  ])
    expect(run('valid', file)).toContain('consumers=true')
  for (const base of ['', 'invalid', '0'.repeat(40), 'f'.repeat(40)])
    expect(run(base, 'README.md')).toContain('base=\nconsumers=true')
})
