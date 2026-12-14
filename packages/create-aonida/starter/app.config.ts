import { defineConfig } from 'aonida'
import { env } from './src/env.server.js'
import { article } from './src/models/article.many.js'
import { page } from './src/models/page.many.js'

export default defineConfig({
  database: { url: env.DATABASE_URL! },
  models: [article, page],
  dashboard: { styles: 'src/dashboard/global.css' },
})
