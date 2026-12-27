import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vite-plus/test'
import { createTranslator, defineCatalog, TranslationProvider, useTranslation } from './index.js'

const orders = defineCatalog({
  owner: 'orders', channel: 'dashboard',
  english: { shipped: { subject: 'Order {{number}} shipped', action: 'View order' } },
  translations: { pl: { shipped: { action: 'Zobacz zamówienie' } } },
})

test('translation scopes isolate equal local keys and interpolate typed English variables', () => {
  const t = createTranslator(orders, 'pl-PL')
  expect(t('shipped.action')).toBe('Zobacz zamówienie')
  expect(t('shipped.subject', { number: 42 })).toBe('Order 42 shipped')
})

test('render-local providers keep concurrent UI locales isolated', () => {
  const greetings = defineCatalog({
    owner: 'shared', channel: 'dashboard',
    english: { greeting: 'Hello' },
    translations: { pl: { greeting: 'Cześć' } },
  })
  function Greeting() {
    const { t } = useTranslation(greetings)
    return createElement('span', null, t('greeting'))
  }
  const render = (locale: string) => renderToStaticMarkup(createElement(
    TranslationProvider,
    { catalog: greetings, locale, children: createElement(Greeting) },
  ))

  expect([render('pl'), render('en')]).toEqual(['<span>Cześć</span>', '<span>Hello</span>'])
})

test('catalog registration rejects malformed resources and locales', () => {
  expect(() => defineCatalog({ owner: 'orders', channel: 'email', english: { subject: '' } })).toThrow('non-empty')
  expect(() => defineCatalog({ owner: 'orders', channel: 'sms', english: { subject: 'Hi' }, translations: { 'pl!': {} } })).toThrow()
  expect(() => defineCatalog({ owner: 'orders', channel: 'email', english: { subject: 'Hi {{name}}' }, translations: { pl: { subject: 'Cześć' } } })).toThrow('interpolation')
  expect(() => defineCatalog({ owner: 'orders', channel: 'email', english: { subject: 'Hi' }, translations: { pl: {}, PL: {} } })).toThrow('Duplicate normalized')
})

// @ts-expect-error a catalog key must exist in its English contract
createTranslator(orders, 'en')('shipped.unknown')
// @ts-expect-error the English interpolation variable is required
createTranslator(orders, 'en')('shipped.subject')
// @ts-expect-error the English interpolation variable is named number
createTranslator(orders, 'en')('shipped.subject', { count: 2 })
