import { expect, test } from 'vite-plus/test'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { createDashboardI18n, registerDashboardResources } from './runtime.js'
import { dashboardErrorMessage, operationMessageText } from './errors.js'

const resources = {
  defaultLanguage: 'pl',
  languages: { en: {}, pl: {} },
  translations: { pl: { errors: { versionConflict: 'Reload the first workspace' } } },
  moduleTranslations: { en: { modules: { orders: { conflict: 'Check order {{id}}' } } } },
}
const presentation = { key: 'modules.orders.conflict', params: { id: 17 } }

test('changing installations drops obsolete module feedback and previous language overrides', async () => {
  const instance = createDashboardI18n()
  const t = instance.t.bind(instance)
  const conflict = new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'internal')
  const fallback = dashboardErrorMessage(t, conflict)
  await registerDashboardResources(instance, 'first', resources)
  expect(dashboardErrorMessage(t, conflict)).toBe('Reload the first workspace')
  expect(operationMessageText(t, presentation, fallback)).toBe('Check order 17')
  await registerDashboardResources(instance, 'second', {
    ...resources,
    translations: {},
    moduleTranslations: {},
  })
  expect.soft(dashboardErrorMessage(t, conflict)).toBe(fallback)
  expect(operationMessageText(t, presentation, fallback)).toBe(fallback)
})

test('invalid resource updates preserve the active language and module feedback', async () => {
  const instance = createDashboardI18n()
  await registerDashboardResources(instance, 'first', resources)
  for (const invalid of [
    { translations: { pl: { errors: { versionConflict: '{{unavailable}}' } } } },
    { moduleTranslations: { en: { errors: { versionConflict: 'overridden' } } } },
    { translations: { de: { errors: { versionConflict: 'unsupported' } } } },
    { defaultLanguage: 'de' },
  ]) {
    await expect(
      registerDashboardResources(instance, 'other', { ...resources, ...invalid }),
    ).rejects.toThrow()
    expect(instance.language).toBe('pl')
    expect(operationMessageText(instance.t.bind(instance), presentation, 'fallback')).toBe(
      'Check order 17',
    )
  }
})

test('live catalog updates replace translated copy without changing the current language', async () => {
  const instance = createDashboardI18n()
  await registerDashboardResources(instance, 'first', resources)
  expect(operationMessageText(instance.t.bind(instance), presentation, 'fallback')).toBe('Check order 17')
  await registerDashboardResources(instance, 'first', {
    ...resources,
    moduleTranslations: { en: { modules: { orders: { conflict: 'Review order {{id}}' } } } },
  })
  expect(instance.language).toBe('pl')
  expect(operationMessageText(instance.t.bind(instance), presentation, 'fallback')).toBe('Review order 17')
})

test('a confirmed or uncertain write takes priority over suggestions to retry', async () => {
  const instance = createDashboardI18n()
  const t = instance.t.bind(instance)
  await registerDashboardResources(instance, 'first', resources)
  for (const [outcome, key] of [
    ['unknown', 'errors.unknownOutcome'],
    ['committed', 'errors.committed'],
  ]) {
    const failure = new DashboardRequestError(
      503,
      'NETWORK_ERROR',
      'provider details',
      [],
      { reason: 'required' },
      undefined,
      presentation,
      undefined,
      [],
      outcome,
    )
    expect(dashboardErrorMessage(t, failure)).toBe(t(key))
  }
})

test('incomplete or unsafe module parameters fall back to the actionable field error', async () => {
  const instance = createDashboardI18n()
  const t = instance.t.bind(instance)
  await registerDashboardResources(instance, 'first', resources)
  for (const invalid of [
    { ...presentation, params: {} },
    { ...presentation, params: { id: Infinity } },
    { ...presentation, params: { id: 'x'.repeat(2001) } },
    { ...presentation, params: { id: 17, constructor: 'not a parameter' } },
    { ...presentation, key: 'errors.committed' },
    { ...presentation, key: 'modules.orders.removed' },
  ]) {
    const failure = new DashboardRequestError(400, 'INVALID_FIELD', 'internal', [
      { code: 'REFERENCE_UNAVAILABLE', presentation: invalid },
    ])
    expect(dashboardErrorMessage(t, failure)).toBe(t('validation.referenceMissing'))
  }
})
