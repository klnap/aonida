import { resolve } from 'node:path'
import { playgroundDatabaseUrl } from './local-postgres.js'

export default { url: playgroundDatabaseUrl(), folder: resolve(import.meta.dir, 'migrations') }
