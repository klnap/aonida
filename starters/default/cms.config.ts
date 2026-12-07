import { defineConfig } from '@klnap/cms'
import { articles } from './src/models/articles.js'
import { pages } from './src/models/pages.js'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [articles, pages],
})
