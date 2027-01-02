import { presentation } from '@aonida/next'
import { defineRouting } from 'next-intl/routing'

const routing = defineRouting({
  locales: ['en', 'pl'], defaultLocale: 'en',
  pathnames: {
    '/articles/[slug]': { en: '/articles/[slug]', pl: '/artykuly/[slug]' },
  },
})
export default presentation({
  secret: process.env.MY_CUSTOM_SECRET,
  models: { articles: routing.pathnames['/articles/[slug]'], 'site-settings': '/' },
})
export { withPresentation } from '@aonida/next'
