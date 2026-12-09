import { defineConfig } from '@aonida/cms'
import { smtpAdapter } from '@aonida/email-smtp'
import { config } from './config.js'
import migration from './migrations.config.js'

export { config } from './config.js'

const mutations = setting('DASHBOARD_LOCAL_MUTATIONS', process.env.TBD_CMS_LOCAL_MUTATIONS ?? '1')
if (process.env.TBD_CMS_LOCAL_MUTATIONS !== undefined && String(Number(mutations)) !== process.env.TBD_CMS_LOCAL_MUTATIONS) {
  throw new Error('DASHBOARD_LOCAL_MUTATIONS and TBD_CMS_LOCAL_MUTATIONS must agree when both are set.')
}
const ids = process.env.DASHBOARD_PUBLIC_MEDIA_IDS?.trim()
const verificationMailpit = process.env.AONIDA_VERIFICATION_MAILPIT === '1'
if (verificationMailpit && process.env.AONIDA_VERIFICATION_DATABASE !== '1') {
  throw new Error('AONIDA_VERIFICATION_MAILPIT is available only with the isolated verification database.')
}
const origin = process.env.AUTH_BASE_URL
const proxy = process.env.AUTH_TRUSTED_PROXY_HEADER
const remote = process.env.REMOTE_MCP_URL
const trustedOrigins = process.env.AUTH_TRUSTED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean)
process.env.PORT ??= process.env.DASHBOARD_PORT ?? '4178'
for (const name of ['DASHBOARD_NAVIGATION', 'DASHBOARD_HOME']) {
  const value = process.env[`TBD_PUBLIC_${name}`] ?? process.env[`VITE_${name}`]
  if (value !== undefined) process.env[`PUBLIC_${name}`] ??= value
}

export default defineConfig({
  ...config,
  database: { url: migration.url },
  ...(verificationMailpit ? { email: smtpAdapter({ host: '127.0.0.1', port: 1025, requireTLS: false, from: { name: 'Aonida verification', address: 'aonida@example.test' } }) } : {}),
  dashboard: { ...config.dashboard, entry: 'dashboard/config.tsx', developerTools: { search: setting('DASHBOARD_LOCAL_SEARCH', '0') } },
  administration: { readOnly: !mutations },
  ...(ids ? { delivery: { localAssetIds: ids.split(',').map(value => value.trim()) } } : {}),
  ...(origin || proxy || trustedOrigins?.length ? { authentication: {
    ...(origin ? { baseURL: origin } : {}),
    ...(proxy ? { trustedProxyHeader: proxy } : {}),
    ...(trustedOrigins?.length ? { trustedOrigins } : {}),
  } } : {}),
  ...(remote ? { remoteMcp: { resource: remote } } : {}),
})

function setting(name: string, fallback: string): boolean {
  const value = process.env[name] ?? fallback
  if (value !== '0' && value !== '1') throw new Error(`${name} must be 0 or 1.`)
  return value === '1'
}
