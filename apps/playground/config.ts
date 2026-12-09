import { contentTransferModule, deterministicTranslationProvider, localStorage, redirectsModule } from '@aonida/cms'
import type { Config } from '@aonida/cms'
import { Example } from '@aonida/example-module'
import { Articles } from './models/articles.js'
import { Categories } from './models/categories.js'
import { Settings } from './models/settings.js'
import { Assets } from './models/assets.js'
import { Downloads } from './models/downloads.js'
import { Pages } from './models/pages.js'
import { Products } from './models/products.js'

const cursorSecret = process.env.CONTENT_CURSOR_SECRET
if (cursorSecret !== undefined && Buffer.byteLength(cursorSecret) < 32) {
  throw new Error('CONTENT_CURSOR_SECRET must contain at least 32 bytes when configured.')
}

const localDeliveryEnabled = process.env.NODE_ENV !== 'production' && Boolean(process.env.DASHBOARD_PUBLIC_MEDIA_IDS?.trim())
const articles: typeof Articles = localDeliveryEnabled ? {
  ...Articles,
  fields: Articles.fields.map(field => field.type === 'assetUsage' && field.name === 'illustration'
    ? { ...field, content: { public: true, media: ['url', 'mimeType', 'width', 'height', 'size', 'duration', 'alt', 'caption', 'framing', 'crop', 'focalPoint', 'poster'] } }
    : field),
} : Articles

export const config: Config = {
  models: [articles, Categories, Products, Pages, Settings, Assets, Downloads],
  modules: [Example, contentTransferModule, redirectsModule()],
  translation: { provider: deterministicTranslationProvider() },
  defaultStorage: 'local',
  storage: [localStorage(), localStorage({ id: 'content-transfer', directory: './data/transfer-artifacts', durable: true })],
  ...(cursorSecret ? { contentAPI: { cursorSecret } } : {}),
}
