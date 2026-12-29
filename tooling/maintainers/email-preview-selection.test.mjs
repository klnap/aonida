import { readFileSync } from 'node:fs'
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
