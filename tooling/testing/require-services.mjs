// Fail before collection: optional provider tests would otherwise silently skip.
const profile = process.env.AONIDA_TEST_SERVICES
const required = ['AONIDA_TEST_POSTGRES_ADMIN_URL']
if (profile === 'redis' || profile === 'cache') required.push('AONIDA_CACHE_REDIS_URL', 'AONIDA_JOBS_REDIS_URL')
if (profile === 'cache') required.push('AONIDA_CACHE_VALKEY_URL')
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing test service endpoint: ${key}`)
  const endpoint = URL.parse(process.env[key])
  if (!endpoint || !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      !endpoint.port || !endpoint.password || endpoint.search || endpoint.hash ||
      (key === 'AONIDA_TEST_POSTGRES_ADMIN_URL'
        ? !['postgres:', 'postgresql:'].includes(endpoint.protocol) || endpoint.pathname !== '/postgres'
        : endpoint.protocol !== 'redis:')) {
    throw new Error(`Invalid local test service endpoint: ${key}`)
  }
}
