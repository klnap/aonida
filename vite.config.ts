import { defineConfig } from 'vite-plus'

function build(cwd: string, dependsOn: string[] = []) {
  return { cwd, dependsOn, command: 'bun run build', cache: false as const }
}

export default defineConfig({
  fmt: { semi: false, singleQuote: true },
  lint: { options: { typeAware: true } },
  run: {
    cache: { scripts: false, tasks: true },
    tasks: {
      'build:sdk': build('packages/sdk'),
      'build:runtime': build('packages/runtime', ['build:sdk']),
      'build:storage-local': build('packages/providers/storage/local', ['build:runtime']),
      'build:storage-sanity': build('packages/providers/storage/sanity', ['build:runtime']),
      'build:smtp': build('packages/providers/email/smtp', ['build:runtime']),
      'build:translation-deepl': build('packages/providers/translation/deepl', ['build:runtime']),
      'build:dashboard': build('packages/dashboard', ['build:runtime']),
      'build:modules': build('packages/modules', ['build:runtime']),
      'build:mcp': build('packages/mcp', ['build:runtime']),
      'build:api': build('packages/api', ['build:modules', 'build:mcp']),
      'build:cli': build('packages/cli', ['build:mcp']),
      'build:framework': build('packages/aonida', [
        'build:api',
        'build:cli',
        'build:dashboard',
        'build:smtp',
        'build:translation-deepl',
        'build:storage-local',
        'build:storage-sanity',
      ]),
      'build:bullmq': build('packages/providers/jobs/bullmq', ['build:framework']),
      'build:playground': {
        cwd: 'apps/playground',
        command: 'bun run build:dashboard',
        dependsOn: ['build:framework'],
        cache: false,
      },
      'build:workspace': build('packages/create-aonida', ['build:playground', 'build:bullmq']),
      'check:build-tooling': {
        command: 'vp check vite.config.ts packages/sdk/vite.config.ts scripts/stage-framework.ts',
        cache: {
          input: [
            { auto: true },
            'bun.lock',
            'vite.config.ts',
            'packages/sdk/vite.config.ts',
            'scripts/stage-framework.ts',
            'tsconfig.json',
          ],
          output: [],
        },
      },
    },
  },
})
