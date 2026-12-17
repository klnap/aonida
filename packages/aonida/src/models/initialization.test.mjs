import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'

const compile = (config) => compileAppSchema({ models: [], ...config })
const legacy = { locales: ['en', 'pl'], defaultLocale: 'pl' }
const invalid = expect.objectContaining({ code: 'INVALID_LOCALIZATION' })

test('legacy metadata obeys the same locale constraints as fresh project initialization', () => {
  const backfill = (metadata) =>
    compile({ localization: { ...legacy, localeMetadata: { pl: metadata } } })
  const fresh = (metadata) => compile({ initialization: { locale: { code: 'pl', ...metadata } } })
  for (const metadata of [
    { label: ' Polski ' },
    { label: 'x'.repeat(121) },
    { label: 1 },
    { flag: 'pl' },
    { direction: 'other' },
  ]) {
    expect(() => fresh(metadata)).toThrow(invalid)
    expect.soft(() => backfill(metadata)).toThrow(invalid)
  }
  for (const metadata of [
    { flag: 'PL', direction: 'ltr', label: 'Polski' },
    { label: 'x'.repeat(120) },
  ]) {
    expect(() => backfill(metadata)).not.toThrow()
    expect(() => fresh(metadata)).not.toThrow()
  }
})

test('initialization rejects conflicting locale ownership before startup', () => {
  for (const localization of [
    { ...legacy, locales: [] },
    { ...legacy, locales: ['en-US', 'en-us'], defaultLocale: 'en-US' },
    { ...legacy, localeMetadata: { fr: { label: 'French' } } },
    { ...legacy, defaultLocale: 'de' },
    { ...legacy, locales: ['all', 'pl'] },
  ])
    expect(() => compile({ localization })).toThrow(invalid)
  const translationDrift = { sourceLocale: 'pl' }
  for (const config of [
    { initialization: { projectName: 'Only' } },
    { localization: legacy, initialization: { projectName: ' ' } },
    { translationDrift, localization: { ...legacy, translationDrift } },
  ]) {
    expect(() => compile(config)).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG' }))
  }
  expect(() =>
    compile({ initialization: { projectName: 'Backfill' }, localization: legacy }),
  ).not.toThrow()
})
