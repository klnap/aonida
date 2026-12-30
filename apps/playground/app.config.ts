import { Config } from 'aonida'
import { smtpAdapter } from 'aonida/email/smtp'
import { createWebhookDispatcher } from '@klnap/cache-invalidation/webhooks'
import type { WebhookDispatchInput } from '@klnap/cache-invalidation/webhooks'
import type { PostgresOutboxOptions } from 'aonida/database/postgres'
import { config } from './config.js'
import { withPlaygroundModelDefaults } from './examples/model-defaults.js'
import migration from './migrations.config.js'

export { config } from './config.js'

const mutations = setting('DASHBOARD_LOCAL_MUTATIONS', process.env.TBD_CMS_LOCAL_MUTATIONS ?? '1')
if (process.env.TBD_CMS_LOCAL_MUTATIONS !== undefined && String(Number(mutations)) !== process.env.TBD_CMS_LOCAL_MUTATIONS) {
  throw new Error('DASHBOARD_LOCAL_MUTATIONS and TBD_CMS_LOCAL_MUTATIONS must agree when both are set.')
}
const ids = process.env.DASHBOARD_PUBLIC_MEDIA_IDS?.trim()
const verificationMailpit = process.env.AONIDA_VERIFICATION_MAILPIT === '1'
const smtpPort = Number(process.env.MAILPIT_SMTP_PORT)
if (verificationMailpit && (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535)) {
  throw new Error('Provide the dynamically mapped MAILPIT_SMTP_PORT for verification.')
}
if (verificationMailpit && process.env.AONIDA_VERIFICATION_DATABASE !== '1') {
  throw new Error('AONIDA_VERIFICATION_MAILPIT is available only with the isolated verification database.')
}
const origin = process.env.AUTH_BASE_URL
const proxy = process.env.AUTH_TRUSTED_PROXY_HEADER
if (process.env.REMOTE_MCP_URL) throw new Error('Disable remoteMcp and use local MCP over stdio.')
const trustedOrigins = process.env.AUTH_TRUSTED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean)
const eventSource = process.env.CMS_EVENT_SOURCE
const cacheWebhookUrl = process.env.CACHE_INVALIDATION_URL
const cacheWebhookSecret = process.env.CACHE_INVALIDATION_SECRET
const hasCacheWebhook = Boolean(cacheWebhookUrl || cacheWebhookSecret || eventSource)
if (hasCacheWebhook && (!eventSource || !cacheWebhookUrl || !cacheWebhookSecret)) {
  throw new Error('Configure CMS_EVENT_SOURCE, CACHE_INVALIDATION_URL, and CACHE_INVALIDATION_SECRET together to enable the website cache webhook.')
}
const webhook = hasCacheWebhook ? createWebhookDispatcher({
  targets: { website: { url: cacheWebhookUrl!, secret: cacheWebhookSecret! } }, retries: 0,
  allowInsecure: process.env.NODE_ENV !== 'production',
}) : undefined
const outboxDispatcher: PostgresOutboxOptions['dispatcher'] | undefined = webhook ? {
  async dispatch(input) {
    const outcome = await webhook.dispatch({
      events: input.events as unknown as WebhookDispatchInput['events'], targets: input.targets,
    })
    return {
      status: outcome.status,
      results: outcome.results.map(result => ({
        target: result.target, status: result.status,
        ...(result.status === 'failed' ? { retryable: true } : result.status === 'rejected' ? { retryable: false } : {}),
        ...(result.error ? { error: result.error } : {}),
      })),
    }
  },
} : undefined
process.env.PORT ??= process.env.DASHBOARD_PORT ?? '4178'
for (const name of ['DASHBOARD_NAVIGATION', 'DASHBOARD_HOME']) {
  const value = process.env[`TBD_PUBLIC_${name}`] ?? process.env[`VITE_${name}`]
  if (value !== undefined) process.env[`PUBLIC_${name}`] ??= value
}

const modelDefaultsExample = process.env.PLAYGROUND_MODEL_DEFAULTS === '1'
const appConfig = modelDefaultsExample ? withPlaygroundModelDefaults(config) : config

export default Config({
  ...appConfig,
  database: { url: migration.url },
  ...(verificationMailpit ? { providers: {
    ...config.providers,
    email: smtpAdapter({ host: '127.0.0.1', port: smtpPort, requireTLS: false, from: { name: 'Aonida verification', address: 'aonida@example.test' } }),
  } } : {}),
  dashboard: { ...config.dashboard, entry: 'dashboard/config.tsx', developerTools: { search: setting('DASHBOARD_LOCAL_SEARCH', '0') } },
  administration: { readOnly: !mutations },
  ...(ids || hasCacheWebhook ? { delivery: {
    ...(ids ? { localAssetIds: ids.split(',').map(value => value.trim()) } : {}),
    ...(hasCacheWebhook ? { outbox: {
      source: eventSource!, targets: ['website'],
      dispatcher: outboxDispatcher!,
    } } : {}),
  } } : {}),
  ...(origin || proxy || trustedOrigins?.length || verificationMailpit ? { authentication: {
    ...(origin ? { baseURL: origin } : {}),
    ...(verificationMailpit ? { emailOtp: true } : {}),
    ...(proxy ? { trustedProxyHeader: proxy } : {}),
    ...(trustedOrigins?.length ? { trustedOrigins } : {}),
  } } : {}),
})

function setting(name: string, fallback: string): boolean {
  const value = process.env[name] ?? fallback
  if (value !== '0' && value !== '1') throw new Error(`${name} must be 0 or 1.`)
  return value === '1'
}
