const databaseUrl = process.env.DATABASE_URL ?? 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432/tbdcms'
const parsedDatabaseUrl = new URL(databaseUrl)
if (!['localhost', '127.0.0.1', '[::1]'].includes(parsedDatabaseUrl.hostname) || parsedDatabaseUrl.port !== '55432' || parsedDatabaseUrl.pathname !== '/tbdcms') {
  throw new Error('Playground migrations are restricted to the dedicated local tbdcms database on 127.0.0.1:55432.')
}

export default {
  dialect: 'postgresql',
  schema: '../../../apps/playground/.generated/database-schema.ts',
  out: '../../../apps/playground/migrations',
  dbCredentials: { url: databaseUrl },
}
