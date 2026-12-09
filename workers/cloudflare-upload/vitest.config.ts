import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [cloudflareTest({ remoteBindings: false, wrangler: { configPath: './wrangler.vitest.toml' } })],
  test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/setup.ts'] },
})
