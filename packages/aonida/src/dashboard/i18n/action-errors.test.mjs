import { expect, test } from 'vite-plus/test'
import {
  dashboardErrorMessage,
  dashboardErrorReason,
  fieldIssueMessage,
  fieldValidationMessage,
} from './errors.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { createDashboardI18n } from './runtime.js'

const instance = createDashboardI18n()
const t = instance.t.bind(instance)

test('bulk refusal displays only actionable positive safe selection limits', () => {
  for (const reason of ['bulkSelectionLimit', 'bulkDestructiveLimit']) {
    for (const limit of [0, -1, 1.5, NaN, Infinity, '10', Number.MAX_SAFE_INTEGER + 1]) {
      expect(dashboardErrorReason(t, reason, { limit })).toBe(t('errors.invalidRequest'))
    }
    expect(dashboardErrorReason(t, reason, { limit: 17 })).toContain('17')
  }
})

test('upload feedback distinguishes zero allowance, missing limits and rejected media types', () => {
  for (const limit of [-1, Infinity, NaN, '2'])
    expect(dashboardErrorReason(t, 'uploadTooLarge', { limit })).toBe(t('errors.uploadLimit'))
  for (const limit of [0, 42])
    expect(dashboardErrorReason(t, 'uploadTooLarge', { limit })).toContain(String(limit))
  const mime = 'image/svg+xml'
  expect(dashboardErrorReason(t, 'mediaTypeNotAllowed', { mime })).toContain(mime)
  for (const invalid of ['image/png; private', 'private', 'image/png\nprivate'])
    expect(dashboardErrorReason(t, 'mediaTypeNotAllowed', { mime: invalid })).not.toContain(
      'private',
    )
})

test('locale deletion blockers identify protected usage only with complete parameters', () => {
  const fallback = t('settings.locales.protectedDeleteBlocker')
  for (const reason of [
    'localeTranslationSourceProtected',
    'localeDefaultCannotDelete',
    'localeFinalCannotDelete',
    'localeHasProtectedUsage',
  ]) {
    expect(dashboardErrorReason(t, reason)).toBe(fallback)
    expect(dashboardErrorReason(t, reason, { locale: 'fr-CH' })).toContain('fr-CH')
  }
  for (const params of [{ model: 'reports' }, { locale: 'fr-CH' }])
    expect(dashboardErrorReason(t, 'localeSelectedByModel', params)).toBe(fallback)
  const detail = dashboardErrorReason(t, 'localeSelectedByModel', {
    model: 'reports',
    locale: 'fr-CH',
  })
  expect(detail).toContain('reports')
  expect(detail).toContain('fr-CH')
})

test('explicit field validation takes precedence over integrity hints and unknown reasons use the structured code', () => {
  const issue = {
    code: 'REFERENCE_UNAVAILABLE',
    reason: 'UNPUBLISH_REFERENCED',
    errorReason: 'bulkSelectionLimit',
    params: { limit: 13 },
  }
  expect(fieldIssueMessage(t, { ...issue, validation: { reason: 'required' } })).toBe(
    t('validation.required'),
  )
  expect(fieldIssueMessage(t, issue)).toBe(t('integrity.reasons.unpublishReferenced'))
  expect(fieldIssueMessage(t, { ...issue, reason: 'constructor' })).toContain('13')
  expect(
    fieldIssueMessage(t, { code: issue.code, reason: 'constructor', errorReason: 'constructor' }),
  ).toBe(t('validation.referenceMissing'))
  expect(fieldIssueMessage(t, { code: 'constructor' })).toBe(t('errors.unexpected'))
})

test('oversized and blank literal feedback falls back to numeric or plural-aware validation', () => {
  for (const [reason, limit] of [
    ['minValue', -3],
    ['maxValue', 15],
    ['minLength', 2],
    ['maxLength', 9],
  ]) {
    for (const literalMessage of ['  ', 'x'.repeat(2001)])
      expect(fieldValidationMessage(t, { reason, limit, literalMessage })).toContain(String(limit))
  }
  const literalMessage = 'x'.repeat(2000)
  expect(fieldValidationMessage(t, { reason: 'required', literalMessage })).toBe(literalMessage)
})

test('unrecognized server codes retain actionable HTTP fallback without exposing raw exceptions', () => {
  for (const [status, key] of [
    [401, 'accessDenied'],
    [403, 'accessDenied'],
    [404, 'notFound'],
    [500, 'unexpected'],
  ]) {
    expect(
      dashboardErrorMessage(t, new DashboardRequestError(status, 'UNRECOGNIZED', 'private')),
    ).toBe(t('errors.' + key))
  }
  expect(dashboardErrorMessage(t, new Error('private'))).toBe(t('errors.unexpected'))
})
