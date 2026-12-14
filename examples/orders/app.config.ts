import { defineConfig } from 'aonida'
import { orders } from './orders.module.js'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  modules: [orders],
  delivery: { outbox: { source: 'https://orders.example/', targets: [] } },
  dashboard: { entry: './dashboard/index.tsx' },
})
