import { defineConfig } from 'vite-plus'

export default defineConfig({
  fmt: { semi: false, singleQuote: true },
  lint: { options: { typeAware: true } },
  test: {
    globalSetup: process.env.AONIDA_TEST_SERVICES
      ? [`${import.meta.dirname}/tooling/testing/services.mjs`]
      : [],
    setupFiles: process.env.AONIDA_TEST_SERVICES
      ? [`${import.meta.dirname}/tooling/testing/require-services.mjs`]
      : [],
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
})
