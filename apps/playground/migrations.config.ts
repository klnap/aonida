import { resolve } from 'node:path'

const url = process.env.DATABASE_URL ?? 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432/tbdcms'
const parsed = new URL(url)
if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.port !== '55432' || parsed.pathname !== '/tbdcms') {
  throw new Error('Playground migrations are restricted to the dedicated local tbdcms database on 127.0.0.1:55432.')
}

export default { url, folder: resolve(import.meta.dir, 'migrations') }
