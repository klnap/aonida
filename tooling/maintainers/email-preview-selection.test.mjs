import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { targetsFor } from './affected.mjs'
import { expect, test } from 'vite-plus/test'

const rootPackage = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const previewSuite = 'tooling/email-preview/render.test.tsx'

test('the offline root test command collects the email preview suite once', () => {
  const selected = rootPackage.scripts.test.split(/\s+/).filter((argument) => argument === previewSuite)
  expect(selected).toHaveLength(1)
})

test('source coverage remains scoped to product source and excludes the tooling preview suite', () => {
  expect(rootPackage.scripts['test:coverage:source']).not.toContain(previewSuite)
})

function discover(script, cwd = process.cwd()) {
  const args = script.split('vp test ')[1].split(/\s+/).map(arg => arg.replaceAll('"', ''))
  const output = execFileSync(new URL('../../node_modules/.bin/vp', import.meta.url).pathname, ['test', 'list', '--filesOnly',
    ...args.filter(arg => !arg.startsWith('--coverage'))], { cwd, encoding: 'utf8' })
  return output.trim().split(/\r?\n/)
}

test('root and source coverage discover ordinary workspace tests and respect dedicated runners', () => {
  const unit = discover(rootPackage.scripts.test)
  const source = discover(rootPackage.scripts['test:coverage:source'])
  const packages = discover('vp test packages/ apps/')
  const modules = new URL('../../packages/modules/', import.meta.url)
  const { scripts } = JSON.parse(readFileSync(new URL('package.json', modules), 'utf8'))
  const moduleTests = discover(scripts.test, modules)
  const integration = discover(scripts['test:integration'], modules)
  expect(targetsFor(['packages/modules/auth/authorization.ts'])).toContain('test')
  expect(targetsFor(['packages/modules/workflows/index.ts'])).not.toContain('test:workflows')
  expect(targetsFor(['packages/modules/workflows/plan.test.ts'])).toEqual(['test:workflows'])
  expect(integration.length).toBeGreaterThan(0)
  expect(integration.every(file => file.includes('.integration.'))).toBe(true)
  for (const file of packages) {
    const worker = file === 'packages/providers/upload/cloudflare/test/worker.test.ts'
    if (file.startsWith('packages/modules/')) {
      const relative = file.slice('packages/modules/'.length)
      expect(moduleTests, file).toContain(relative)
      expect(integration.includes(relative), file).toBe(file.includes('.integration.'))
    }
    const service = file.startsWith('packages/aonida/postgres-test/') || file.startsWith('packages/modules/') && file.includes('.integration.') ||
      file.startsWith('packages/providers/jobs/bullmq/test/')
    expect(unit.includes(file), file).toBe(!worker && !service)
    expect(source.includes(file), file).toBe(!worker)
  }
  expect(new Set(unit).size).toBe(unit.length)
  expect(unit).toContain(previewSuite)
  expect(source).not.toContain(previewSuite)
}, 30000)
