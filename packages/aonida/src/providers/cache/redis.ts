import { binaryStore, storedValue } from './codec.js'
import { OperationError } from '../../errors.js'
import { cacheSettings, type CacheOptions, type CacheProvider } from './coordinator.js'

/** One lazy, disposable connection per application. The cache controller bounds retries. */
export function redisCache(options: CacheOptions & {
  compression?: boolean; url: string; namespace: string; secret: string
}): CacheProvider {
  const { compression, url, namespace, secret, ...limits } = options
  const endpoint = typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined
  if (!endpoint || !['redis:', 'rediss:'].includes(endpoint.protocol) || !endpoint.hostname ||
    endpoint.search || endpoint.hash || !/^\/?\d*$/.test(endpoint.pathname))
    throw new OperationError('INVALID_CONFIG', 'Supply a Redis or TLS Redis cache URL with an optional database number.')
  const provider: CacheProvider = {
    ...limits, identity: () => ({ namespace, secret }),
    open: binaryStore(compression, () => {
      type Client = import('ioredis').Redis
      let client: Client | undefined
      let connecting: Promise<Client> | undefined
      let closed = false
      async function connect() {
        const { Redis } = await import('ioredis')
        if (closed) throw Error('Cache closed')
        const connection = new Redis(url, {
          lazyConnect: true, enableOfflineQueue: false, connectTimeout: timeout, commandTimeout: timeout, socketTimeout: timeout,
          maxRetriesPerRequest: 0, retryStrategy: () => null, autoResendUnfulfilledCommands: false,
        })
        client = connection
        connection.on('error', () => { /* The controller counts failed requests without logging client errors. */ })
        try {
          await connection.connect()
          return connection
        } catch (error) {
          connection.disconnect()
          throw error
        }
      }
      async function execute<T>(work: (ready: Client) => Promise<T>) {
        if (closed) throw Error('Cache closed')
        if (!connecting && client?.status !== 'ready') {
          client?.disconnect()
          connecting = connect().finally(() => { connecting = undefined })
        }
        const ready = connecting ? await connecting : client!
        try { return await work(ready) }
        catch (error) { ready.disconnect(); throw error }
      }
      return {
        async get(key, maxBytes) {
          // Inclusive end allows the envelope verifier to reject a truncated oversized value.
          return storedValue(await execute(c => c.getrangeBuffer(key, 0, maxBytes)))
        },
        async pair(key, journal, maxBytes) {
          const values = await execute(c => c.callBuffer('EVAL',
            "return {redis.call('GETRANGE', KEYS[1], 0, ARGV[1]), redis.call('GETRANGE', KEYS[2], 0, ARGV[1])}",
            2, key, journal, maxBytes)) as [Buffer, Buffer]
          return [storedValue(values[0]), storedValue(values[1])] as const
        },
        async set(key, value, ttl) { await execute(c => c.set(key, value, 'PX', ttl)) },
        async replace(key, expected, value, ttl) {
          // Compare exact bytes inside the server. Avoid fetching an oversized forged value.
          const script = `
            if ARGV[1] == 'missing' then
              if redis.call('EXISTS', KEYS[1]) ~= 0 then return 0 end
            elseif redis.call('STRLEN', KEYS[1]) ~= string.len(ARGV[2])
                or redis.call('GET', KEYS[1]) ~= ARGV[2] then return 0 end
            redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4])
            return 1`
          return await execute(c => c.eval(script, 1, key, expected === undefined ? 'missing' : 'present',
            expected ?? '', value, ttl)) === 1
        },
        close() { closed = true; client?.disconnect() },
      }
    }),
  }
  const { timeout } = cacheSettings(provider)
  return provider
}
