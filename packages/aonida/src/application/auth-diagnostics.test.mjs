import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'

const cli = join(import.meta.dirname, '../cli.ts')
const explicitSecret = 'explicit-auth-secret-sentinel-' + 'e'.repeat(32)
const environmentSecret = 'environment-auth-secret-sentinel-' + 'v'.repeat(32)
const obsoleteSecret = 'obsolete-auth-secret-sentinel-' + 'o'.repeat(32)

async function inProject(run) {
  const root = await mkdtemp(join(tmpdir(), 'aonida-auth-diagnostics-'))
  try { await run(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

function invoke(root, command, environment = {}) {
  return spawnSync('bun', [cli, command, '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, NODE_ENV: 'development', AONIDA_AUTH_SECRET: '', BETTER_AUTH_SECRET: '', ...environment },
  })
}

async function writeConfig(root, config) {
  await writeFile(join(root, 'app.config.ts'), `export default ${JSON.stringify(config)}\n`)
}

function config(explicit) {
  return {
    database: { url: 'postgres://127.0.0.1:1/aonida_test_auth_diagnostics' },
    authentication: explicit ? { secret: explicitSecret } : {},
  }
}

function authenticationCheck(payload) {
  return payload.checks?.find(check => check.capability === 'authentication.secret')
}

test('config:validate and app:info report only the configured authentication secret source', () =>
  inProject(async root => {
    for (const [command, selected, expectedCode] of [
      ['config:validate', explicitSecret, 'AUTH_SECRET_EXPLICIT'],
      ['app:info', explicitSecret, 'AUTH_SECRET_EXPLICIT'],
      ['config:validate', undefined, 'AUTH_SECRET_ENVIRONMENT'],
      ['app:info', undefined, 'AUTH_SECRET_ENVIRONMENT'],
    ]) {
      await writeConfig(root, config(selected))
      const result = invoke(root, command, { AONIDA_AUTH_SECRET: environmentSecret })
      expect(result.status).toBe(0)
      const payload = JSON.parse(result.stdout)
      expect(authenticationCheck(payload)).toMatchObject({
        capability: 'authentication.secret',
        code: expectedCode,
      })
      const output = result.stdout + result.stderr
      expect(output).not.toContain(explicitSecret)
      expect(output).not.toContain(environmentSecret)
      expect(output).not.toContain(obsoleteSecret)
    }
  }), 30000)

test('production requires the native secret and rejects remote MCP with stdio remediation', () =>
  inProject(async root => {
    const missingConfig = config(undefined)
    await writeConfig(root, missingConfig)
    const missing = invoke(root, 'config:validate', {
      NODE_ENV: 'production', AONIDA_AUTH_SECRET: '', BETTER_AUTH_SECRET: obsoleteSecret,
    })
    expect(missing.status).toBe(1)
    const missingPayload = JSON.parse(missing.stdout)
    expect(missingPayload.diagnostic).toMatchObject({ code: 'AUTH_SECRET_REQUIRED' })
    expect(missing.stdout + missing.stderr).not.toContain(obsoleteSecret)

    const remoteConfig = { ...config(explicitSecret), remoteMcp: { resource: 'https://mcp.invalid/resource' } }
    await writeConfig(root, remoteConfig)
    const remote = invoke(root, 'config:validate')
    expect(remote.status).toBe(1)
    expect(JSON.stringify(JSON.parse(remote.stdout)).toLowerCase()).toContain('stdio')
    expect(remote.stdout + remote.stderr).not.toContain(explicitSecret)
  }), 30000)

test('doctor retains authentication source evidence when the local database is unavailable', () =>
  inProject(async root => {
    const selected = config(undefined)
    await writeConfig(root, selected)
    const result = invoke(root, 'doctor', { AONIDA_AUTH_SECRET: environmentSecret })
    expect(result.status).toBe(1)
    const payload = JSON.parse(result.stdout)
    expect(authenticationCheck(payload)).toMatchObject({
      capability: 'authentication.secret',
      code: 'AUTH_SECRET_ENVIRONMENT',
    })
    expect(payload.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ capability: 'database', status: 'unavailable' }),
    ]))
    expect(result.stdout + result.stderr).not.toContain(environmentSecret)
  }), 30000)
