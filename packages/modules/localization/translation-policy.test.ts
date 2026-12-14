import { expect, test } from 'vite-plus/test'
import { validateTranslationConfig, type TranslationProvider } from './translation.js'

const translate: TranslationProvider['translate'] = async () => { throw new Error('Configuration validation must never send content') }

test('permits disabled and local translation without external disclosure consent', () => {
  expect(() => validateTranslationConfig(undefined, undefined)).not.toThrow()
  expect(() => validateTranslationConfig({ translate, dataBoundary: 'local' }, undefined)).not.toThrow()
})

test.each([{ translate }, { translate, dataBoundary: 'external' } as const])(
  'requires explicit opt-in for providers that may disclose content', provider => {
    expect(() => validateTranslationConfig(provider, undefined)).toThrow('allowExternalContent: true')
    expect(() => validateTranslationConfig(provider, { allowExternalContent: false })).toThrow('allowExternalContent: true')
    expect(() => validateTranslationConfig(provider, { allowExternalContent: true })).not.toThrow()
  },
)

test('rejects translation configuration without an adapter even after explicit opt-in', () => {
  expect(() => validateTranslationConfig(undefined, { allowExternalContent: true })).toThrow('valid translation provider')
})
