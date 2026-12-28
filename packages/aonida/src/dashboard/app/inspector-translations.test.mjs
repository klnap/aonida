import { expect, test } from 'vite-plus/test'
import { createDashboardI18n, registerDashboardResources } from '../i18n/runtime.js'
import { inspectTranslation } from './inspector-translations.js'

test('reports the active locale, fallback and override chain without returning message contents', async () => {
  const instance = createDashboardI18n()
  const resources = {
    defaultLanguage: 'pl', languages: { en: {}, pl: {} },
    translations: { pl: { publishing: { publish: 'Publikuj' } }, en: { modules: { orders: { title: 'Private sentinel' } } } },
    moduleTranslations: { en: { modules: { orders: { title: 'Orders' } } } },
  }
  await registerDashboardResources(instance, 'test', resources)
  expect(inspectTranslation(instance, resources, 'publishing.publish', 'pl')).toEqual({
    key: 'publishing.publish', requested: 'pl', resolved: 'pl', sources: ['app'],
  })
  expect(inspectTranslation(instance, resources, 'modules.orders.title', 'pl')).toEqual({
    key: 'modules.orders.title', requested: 'pl', resolved: 'en', sources: ['orders', 'app'],
  })
  expect(inspectTranslation(instance, resources, 'publishing.publish', 'en')?.sources).toEqual(['aonida'])
  expect(inspectTranslation(instance, resources, 'unknown.key', 'pl')).toBeUndefined()
  expect(inspectTranslation(instance, resources, 'other:private', 'en')).toBeUndefined()
})
