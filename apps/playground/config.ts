import { importExportModule, deterministicTranslationProvider, localStorage, redirectsModule } from 'aonida'
import type { AppConfig, Model } from 'aonida'
import { Example } from '@aonida/example-module'
import { Articles } from './models/articles.js'
import { Categories } from './models/categories.js'
import { Settings } from './models/settings.js'
import { Assets } from './models/assets.js'
import { Downloads } from './models/downloads.js'
import { Pages } from './models/pages.js'
import { Products } from './models/products.js'
import { playgroundDatabaseUrl } from './local-postgres.js'

const cursorSecret = process.env.CONTENT_CURSOR_SECRET
if (cursorSecret !== undefined && Buffer.byteLength(cursorSecret) < 32) {
  throw new Error('CONTENT_CURSOR_SECRET must contain at least 32 bytes when configured.')
}

const localDeliveryEnabled = process.env.NODE_ENV !== 'production' && Boolean(process.env.DASHBOARD_PUBLIC_MEDIA_IDS?.trim())
const articles: Model = localDeliveryEnabled ? {
  ...Articles,
  fields: Articles.fields.map(field => field.type === 'assetUsage' && field.name === 'illustration'
    ? { ...field, content: { public: true, media: ['url', 'mimeType', 'width', 'height', 'size', 'duration', 'alt', 'caption', 'framing', 'crop', 'focalPoint', 'poster'] } }
    : field),
} : Articles

const verificationStorage = process.env.AONIDA_VERIFICATION_DATABASE === '1'
  ? new URL(playgroundDatabaseUrl()).pathname.slice(1)
  : undefined
const dataDirectory = verificationStorage ? `./.aonida/verification/${verificationStorage}` : './data'

export const config: Omit<AppConfig, 'database'> = {
  models: [articles, Categories, Products, Pages, Settings, Assets, Downloads],
  modules: [Example, importExportModule, { ...redirectsModule(), enabled: false }],
  providers: {
    translation: deterministicTranslationProvider(),
    storage: {
      media: localStorage({ directory: dataDirectory + '/media' }),
      private: localStorage({ id: 'content-transfer', directory: dataDirectory + '/transfer-artifacts', durable: true }),
    },
  },
  ...(cursorSecret ? { contentAPI: { cursorSecret } } : {}),
}
