import { defineConfig } from 'i18next-cli'
import { builtInDashboardTranslations } from './packages/aonida/src/dashboard/i18n/config.ts'

const scratch = '.i18next-check'

export default defineConfig({
  locales: Object.keys(builtInDashboardTranslations),
  extract: {
    input: [
      'packages/aonida/src/dashboard/**/*.{ts,tsx}',
      'packages/modules/*/dashboard/**/*.{ts,tsx}',
      'packages/modules/media/**/*.tsx',
      'apps/playground/modules/**/*.{ts,tsx}',
      'apps/playground/dashboard/**/*.tsx',
    ],
    ignore: ['**/*.generated.ts', 'packages/aonida/src/dashboard/i18n/translations/**'],
    output: process.env.DASHBOARD_I18N_CHECK_OUTPUT ?? `${scratch}/{{language}}/{{namespace}}.json`,
    defaultNS: 'dashboard',
    functions: ['t', '*.t', 'message', 'uiMessage'],
    primaryLanguage: 'en',
    removeUnusedKeys: false,
  },
  types: {
    input: `${scratch}/en/dashboard.json`,
    output: `${scratch}/types/i18next.d.ts`,
    resourcesFile: `${scratch}/types/resources.d.ts`,
  },
  lint: {
    acceptedTags: 'all',
    acceptedAttributes: [
      'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'title', 'alt', 'placeholder',
      'label', 'tooltip', 'description', 'heading', 'confirmText', 'cancelText', 'selectedLabel',
      'labelText', 'textValue', 'error', 'searchPlaceholder', 'sortLabel', 'emptyLabel',
      'loadingText', 'emptyText', 'submitLabel', 'buttonLabel', 'closeLabel',
    ],
    checkInterpolationParams: true,
    checkTranslationPlaceholders: 'error',
    checkConcatenation: 'error',
  },
})
