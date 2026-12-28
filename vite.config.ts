import { defineConfig } from 'vite-plus'

export default defineConfig({
  fmt: { semi: false, singleQuote: true },
  lint: { options: { typeAware: true } },
  test: {
    include: ['**/*.test.{ts,tsx,js,mjs,cjs}', '**/*.spec.{ts,tsx,js,mjs,cjs}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.aonida/**'],
    maxWorkers: 2,
    coverage: {
      include: ['{packages,apps,examples,scripts}/**/*.{ts,tsx,js,mjs,cjs}'],
      exclude: [
        '**/{node_modules,dist,.aonida,.next,postgres-test,test,tests}/**',
        '**/*.{test,spec,type-test,config,d}.{ts,tsx,js,mjs,cjs}',
      ],
      thresholds: {
        // These budgets come from the offline baseline. Negative values cap missed branches.
        'packages/modules/auth/password-policy.ts': { lines: 100, functions: 100 },
        'packages/modules/auth/authorization.ts': { branches: -25 },
        'packages/modules/content/query.ts': { branches: -132 },
        'packages/aonida/src/models/exact-number.ts': { branches: -34 },
        'packages/aonida/src/contracts/filter-expression.ts': { branches: -29 },
        'packages/modules/content/rich-text/heading-anchors.ts': { branches: -30 },
        'packages/aonida/src/application/dashboard-redirect.ts': {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
        'packages/modules/media/framing.ts': {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
      },
    },
  },
  run: {
    cache: { scripts: false, tasks: true },
    tasks: {
      'check:build-tooling': {
        command:
          'vp check vite.config.ts packages/sdk/vite.config.ts scripts/stage-framework.ts scripts/stage-bullmq.ts scripts/check-package-exports.ts',
        cache: {
          env: ['CI', 'NODE_ENV'],
          input: [
            { auto: true },
            'bun.lock',
            'bunfig.toml',
            'package.json',
            'packages/aonida/package.json',
            'packages/sdk/package.json',
            'vite.config.ts',
            'packages/sdk/vite.config.ts',
            'scripts/stage-framework.ts',
            'scripts/stage-bullmq.ts',
            'scripts/check-package-exports.ts',
            'tsconfig.json',
            'packages/aonida/tsconfig.json',
            'packages/sdk/tsconfig.json',
          ],
          output: [],
        },
      },
    },
  },
})
