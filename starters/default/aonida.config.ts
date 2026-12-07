import { defineConfig } from '@aonida/cms'
import { env } from './src/env.server.js'
import { articles } from './src/models/articles.js'
import { pages } from './src/models/pages.js'

export default defineConfig({
  database: { url: env.DATABASE_URL! },
  models: [articles, pages],
  dashboard: { styles: 'src/dashboard/global.css' },
})
