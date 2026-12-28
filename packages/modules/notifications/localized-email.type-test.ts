import { defineCatalog } from 'aonida/i18n'
import { localizedEmail, type LocalizedEmail } from './localized-email.js'

const catalog = defineCatalog({
  owner: 'module:orders', channel: 'email',
  english: { subject: 'Shipped {{number}}', preview: 'On the way' },
})
export const orders: LocalizedEmail<{ number: string }> = localizedEmail(catalog, ({ t, data }) => {
  // @ts-expect-error The generated subject requires an order number.
  t('subject')
  // @ts-expect-error Other owners cannot introduce unknown translation keys.
  t('unregistered')
  // @ts-expect-error Notification data retains its declared shape.
  t('subject', { number: data.unknown })
  return { subject: t('subject', { number: data.number }), preview: t('preview'), body: data.number }
})
