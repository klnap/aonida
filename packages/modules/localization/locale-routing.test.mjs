import { expect, test } from 'vite-plus/test'
import { localeChains, prepareContentLocale } from './localization.js'
import { parseConfiguration } from './configuration.js'

test('groups are labels, scripts and regions remain independent identities', () => {
  const { locales } = parseConfiguration({ version: 1, localization: { locales: [
    { code: 'zh-hans', group: 'Chinese' }, { code: 'zh-hant', group: 'Chinese' },
    { code: 'pt-br', fallback: 'pt-pt' }, { code: 'pt-PT' }, { code: 'en' },
  ] } }).localization
  expect(locales.map(l => l.code)).toEqual(['en', 'pt-BR', 'pt-PT', 'zh-Hans', 'zh-Hant'])
  expect(localeChains(locales)).toEqual(new Map([['pt-BR', ['pt-BR', 'pt-PT']]]))
  expect(localeChains([{ code: 'en' }]).size).toBe(0)
  expect(() => prepareContentLocale({ code: 'en-us', fallback: 'EN-US' })).toThrow()
  for (const group of ['', ' ', 'x'.repeat(121), 5]) expect(() => prepareContentLocale({ code: 'en', group })).toThrow()
})

test('fallback paths terminate, reject unknown targets and bound traversal', () => {
  const chain = Array.from({ length: 17 }, (_, i) => ({ code: String(i), ...(i ? { fallback: String(i - 1) } : {}) }))
  expect(localeChains(chain.slice(0, 16)).get('15')).toHaveLength(16)
  expect(() => localeChains(chain)).toThrow()
  expect(() => localeChains(chain.slice(1, 4))).toThrow()
  expect(() => localeChains([{ code: 'en', fallback: 'pl' }, { code: 'pl', fallback: 'en' }])).toThrow()
})
