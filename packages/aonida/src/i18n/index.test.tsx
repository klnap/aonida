import { I18nextProvider } from 'react-i18next'
import { createInstance } from 'i18next'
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

test('plural keys use the overlay locale and recompute the category on English fallback', () => {
  const english = { cart: { items_one: '{{count}} item', items_other: '{{count}} items' } }
  const catalog = defineCatalog({
    owner: 'orders', channel: 'dashboard', english,
    translations: { pl: { cart: { items_few: '{{count}} przedmioty', items_many: '{{count}} przedmiotów' } } },
  })
  const translate = createTranslator(catalog, 'pl-PL')
  expect(translate('cart.items', { count: 2 })).toBe('2 przedmioty')
  expect(translate('cart.items', { count: 5 })).toBe('5 przedmiotów')
  expect(translate('cart.items', { count: 1 })).toBe('1 item')
  expect(createTranslator(catalog, 'en')('cart.items', { count: 2 })).toBe('2 items')
  expect(() => defineCatalog({ owner: 'orders', channel: 'dashboard', english,
    translations: { pl: { cart: { items_two: '{{count}}' } } } })).toThrow('orders.dashboard.pl.cart.items_two')
  expect(() => defineCatalog({ owner: 'orders', channel: 'dashboard', english,
    translations: { pl: { cart: { items_few: '{{amount}}' } } } })).toThrow('interpolation')
  // @ts-expect-error a plural family requires a numeric count
  translate('cart.items', { count: '2' })
  // @ts-expect-error a plural family requires count
  translate('cart.items')
})

test('server translators keep language and interpolation options separate', () => {
  const catalog = defineCatalog({
    owner: 'orders', channel: 'email', english: { subject: 'Order {{lng}}' },
    translations: { pl: { subject: 'Zamówienie {{lng}}' } },
  })
  const polish = createTranslator(catalog, 'pl-PL')
  const english = createTranslator(catalog, 'en')
  expect(polish('subject', { lng: 'en' })).toBe('Zamówienie en')
  expect(english('subject', { lng: 'pl' })).toBe('Order pl')
})

test('Dashboard module overrides apply only to the matching scoped hook and installation', async () => {
  const catalog = defineCatalog({ ...orders, owner: 'module:orders' })
  const instance = createInstance()
  await instance.init({
    lng: 'pl', fallbackLng: 'en', resources: {
      en: { dashboard: { modules: { orders: catalog.english } } },
      pl: { dashboard: { modules: { orders: { shipped: { action: 'Otwórz' } } } } },
    },
  })
  function Order() {
    const { t } = useTranslation(catalog)
    return <span>{t('shipped.action')} {t('shipped.subject', { number: 42 })}</span>
  }
  expect(renderToStaticMarkup(<I18nextProvider i18n={instance}><Order /></I18nextProvider>))
    .toBe('<span>Otwórz Order 42 shipped</span>')
  expect(renderToStaticMarkup(
    <I18nextProvider i18n={instance}>
      <TranslationProvider catalog={catalog} locale="en"><Order /></TranslationProvider>
    </I18nextProvider>,
  )).toBe('<span>View order Order 42 shipped</span>')
  expect(createTranslator(catalog, 'pl')('shipped.action')).toBe('Zobacz zamówienie')
})
