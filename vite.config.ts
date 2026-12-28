import { defineConfig } from 'vite-plus'
import framework from './packages/aonida/package.json'

function build(cwd: string, dependsOn: string[] = []) {
  return { cwd, dependsOn, command: 'bun run build', cache: false as const }
}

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
      'build:sdk': build('packages/sdk'),
      'build:aonida-contracts': {
        cwd: 'packages/aonida',
        command: 'bun run build:contracts',
        dependsOn: ['build:sdk'],
        cache: false,
      },
      'build:storage-local': build('packages/providers/storage/local', ['build:aonida-contracts']),
      'build:storage-s3': build('packages/providers/storage/s3', ['build:aonida-contracts']),
      'build:storage-sanity': build('packages/providers/storage/sanity', [
        'build:aonida-contracts',
      ]),
      'build:smtp': build('packages/providers/email/smtp', ['build:aonida-contracts']),
      'build:translation-deepl': build('packages/providers/translation/deepl', [
        'build:aonida-contracts',
      ]),
      'build:modules': build('packages/modules', ['build:aonida-contracts']),
      'build:mcp': build('packages/mcp', ['build:aonida-contracts']),
      'build:cli': build('packages/cli', ['build:mcp']),
      'build:framework': build('packages/aonida', [
        'build:modules',
        'build:mcp',
        'build:cli',
        'build:smtp',
        'build:translation-deepl',
        'build:storage-local',
        'build:storage-sanity',
        'build:storage-s3',
      ]),
      'build:bullmq': {
        cwd: 'packages/providers/jobs/bullmq',
        command: 'bun run build && bun ../../../../scripts/stage-bullmq.ts',
        dependsOn: ['build:framework'],
        cache: false,
      },
      'build:playground': {
        cwd: 'apps/playground',
        // A fresh workspace install can precede creation of the compiled bin link.
        command: `bun ../../packages/aonida/${framework.bin.aonida} build`,
        dependsOn: ['build:framework'],
        cache: false,
      },
      'build:distributions': build('packages/create-aonida', ['build:bullmq']),
      'build:workspace': build('packages/create-aonida', ['build:playground', 'build:bullmq']),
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
