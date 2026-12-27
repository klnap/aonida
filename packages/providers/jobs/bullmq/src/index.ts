import { createPostgresBackend, Queue, runMigrations, Worker } from 'bullmq'
import type { ConnectionOptions, PostgresConnectionOptions, PostgresPoolConfig } from 'bullmq'
import { Pool } from 'pg'
import type { JobsAPI } from 'aonida'

const wakeName = 'aonida.process-due-jobs'
const schedulerId = 'aonida-native-jobs-poll'

export interface BullMQRunnerOptions {
  /** Select a backend explicitly. PostgreSQL uses BullMQ's own `bullmq` schema. */
  readonly backend?: 'redis' | 'postgres'
  /** Backend-specific BullMQ connection options. */
  readonly connection: ConnectionOptions | PostgresConnectionOptions
  /** The native PostgreSQL-backed Jobs API. It remains the only source of invocation state and handler execution. */
  readonly jobs: Pick<JobsAPI, 'processBatch'>
  readonly queueName?: string
  readonly pollIntervalMs?: number
  readonly batchSize?: number
  readonly concurrency?: number
}

export interface BullMQRunner {
  close(): Promise<void>
}

/**
 * Runs a BullMQ worker that wakes the native PostgreSQL runner. BullMQ stores only recurring wakeups;
 * claims, attempts, retries, cancellation, progress and results remain in the native PostgreSQL ledger.
 */
export async function createBullMQRunner(options: BullMQRunnerOptions): Promise<BullMQRunner> {
  const pollIntervalMs = options.pollIntervalMs ?? 1000
  const batchSize = options.batchSize ?? 10
  const concurrency = options.concurrency ?? 1
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 250 || pollIntervalMs > 60_000) throw new RangeError('BullMQ poll interval must be between 250 and 60000 milliseconds.')
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new RangeError('Native job batch size must be between 1 and 100.')
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new RangeError('BullMQ worker concurrency must be between 1 and 32.')

  const queueName = options.queueName ?? 'aonida-native-jobs'
  const queue = options.backend === 'postgres'
    ? new Queue(queueName, { connection: options.connection as PostgresConnectionOptions }, createPostgresBackend)
    : new Queue(queueName, { connection: options.connection as ConnectionOptions })
  const shutdown = new AbortController()
  const processor = async (job: { name: string }) => {
    if (job.name !== wakeName) throw new Error(`Unknown BullMQ wakeup job "${job.name}".`)
    await options.jobs.processBatch({ limit: batchSize, signal: shutdown.signal })
  }
  const schedule = () => queue.upsertJobScheduler(schedulerId, { every: pollIntervalMs }, {
    name: wakeName,
    data: {},
    opts: { removeOnComplete: 100, removeOnFail: 1000 },
  })
  // The backend emits ready again after reconnect, including after a cold Redis restart.
  // Upsert by the same queue-scoped ID so peers converge on one schedule.
  const reconnect = () => {
    void schedule().catch(() => {
      if (!shutdown.signal.aborted) console.error('BullMQ wakeup registration failed after reconnect. Check Redis and restart a runner.')
    })
  }
  shutdown.signal.addEventListener('abort', () => queue.getBackend().removeListener('ready', reconnect), { once: true })
  let waitForWorker: () => Promise<unknown> = async () => undefined
  let closeWorker: () => Promise<void> = async () => undefined

  try {
    if (options.backend === 'postgres') {
      const worker = new Worker(queueName, processor, { connection: options.connection as PostgresConnectionOptions, concurrency }, createPostgresBackend)
      waitForWorker = () => worker.waitUntilReady()
      closeWorker = () => worker.close()
    } else {
      const worker = new Worker(queueName, processor, { connection: options.connection as ConnectionOptions, concurrency })
      waitForWorker = () => worker.waitUntilReady()
      closeWorker = () => worker.close()
    }
    await Promise.all([queue.waitUntilReady(), waitForWorker()])
    if (options.backend !== 'postgres') queue.getBackend().on('ready', reconnect)
    await schedule()
  } catch (error) {
    shutdown.abort()
    await closeResources([closeWorker, () => queue.close()])
    throw error
  }

  let closing: Promise<void> | undefined
  return { close() {
    return closing ??= (async () => {
      // Scheduling is queue-scoped. Closing one worker must not disable its peers.
      shutdown.abort()
      await closeResources([closeWorker, () => queue.close()])
    })()
  } }
}

async function closeResources(actions: readonly (() => Promise<unknown>)[]): Promise<void> {
  let firstFailure: unknown
  for (const action of actions) {
    try { await action() }
    catch (error) { firstFailure ??= error }
  }
  if (firstFailure !== undefined) throw firstFailure
}

/** Apply only BullMQ-owned migrations in a deployment step; runtime worker startup never migrates. */
export async function migrateBullMQPostgres(connection: string | PostgresPoolConfig): Promise<number> {
  const pool = new Pool(typeof connection === 'string' ? { connectionString: connection } : connection)
  try {
    const client = await pool.connect()
    try { return await runMigrations(client, typeof connection === 'string' ? undefined : connection.schema) }
    finally { client.release() }
  } finally { await pool.end() }
}

/** Configure Redis wakeups without opening a connection until jobs:worker starts. */
export function bullmq(options: { readonly url: string; readonly namespace?: string; readonly pollIntervalMs?: number }) {
  const { url, namespace = 'aonida-native-jobs', pollIntervalMs = 1000 } = options
  if (!URL.canParse(url) || !['redis:', 'rediss:'].includes(new URL(url).protocol) || !new URL(url).hostname)
    throw new Error('Queue requires a redis:// or rediss:// URL.')
  if (!/^[\w-]{1,100}$/.test(namespace)) throw new Error('Invalid queue namespace.')
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 250 || pollIntervalMs > 60_000)
    throw new RangeError('BullMQ poll interval must be between 250 and 60000 milliseconds.')
  return {
    async start(jobs: Pick<JobsAPI, 'processBatch'>): Promise<BullMQRunner> {
      const { Redis } = await import('ioredis')
      const connection = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true, connectTimeout: 5000 })
      try {
        await connection.connect()
        const memory = await connection.info('memory')
        if (!/^maxmemory_policy:noeviction\s*$/m.test(memory))
          throw new Error('Queue requires verified Redis noeviction. Use a separate queue URL if cache eviction is enabled.')
        const runner = await createBullMQRunner({ connection, jobs, queueName: namespace, pollIntervalMs })
        let closing: Promise<void> | undefined
        return { close: () => closing ??= runner.close().finally(() => connection.disconnect()) }
      } catch (error) {
        connection.disconnect()
        throw error
      }
    },
  }
}
