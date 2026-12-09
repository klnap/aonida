import { Queue, Worker } from 'bullmq'
import type { JobsAPI } from '@aonida/cms'

const wakeName = 'aonida.process-due-jobs'
const schedulerId = 'aonida-native-jobs-poll'

export interface BullMQRunnerOptions {
  /** Redis connection options accepted by BullMQ. Redis is required only when this adapter is installed and started. */
  readonly connection: ConstructorParameters<typeof Queue>[1] extends { connection?: infer C } ? C : never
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
  const queue = new Queue(queueName, { connection: options.connection })
  const worker = new Worker(queueName, async job => {
    if (job.name !== wakeName) throw new Error(`Unknown BullMQ wakeup job "${job.name}".`)
    await options.jobs.processBatch({ limit: batchSize })
  }, { connection: options.connection, concurrency })

  try {
    await queue.upsertJobScheduler(schedulerId, { every: pollIntervalMs }, {
      name: wakeName,
      data: {},
      opts: { removeOnComplete: 100, removeOnFail: 1000 },
    })
  } catch (error) {
    await Promise.allSettled([worker.close(), queue.close()])
    throw error
  }

  return { async close() {
    await worker.close()
    await queue.removeJobScheduler(schedulerId)
    await queue.close()
  } }
}
