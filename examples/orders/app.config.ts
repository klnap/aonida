import { Config } from 'aonida'
import { orders } from './orders.module.js'

export default Config({
  database: { url: process.env.DATABASE_URL! },
  encryption: { key: process.env.AONIDA_ENCRYPTION_KEY! },
  modules: [orders],
  delivery: { outbox: { source: 'https://orders.example/', targets: [] } },
  dashboard: { entry: './dashboard/index.tsx' },
})
