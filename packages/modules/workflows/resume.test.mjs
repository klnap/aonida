import { expect, test, vi } from 'vite-plus/test'
import { resume } from './runner.js'

// Persisted join after one branch failed and its sibling's worker stopped mid-attempt.
function interrupted(code) {
  const job = crypto.randomUUID()
  const run = {
    id: crypto.randomUUID(),
    job,
    status: 'running',
    commands: [
      { key: 'left', mode: 'local' },
      { key: 'right', mode: 'local' },
    ],
    attempts: [
      {
        key: 'left',
        job,
        deliveryAttempt: 1,
        started: Date.parse('2026-03-04T11:59:30Z'),
        outcome: 'rolledBack',
        failure: code,
      },
      {
        key: 'right',
        job,
        deliveryAttempt: 1,
        started: Date.parse('2026-03-04T11:59:30Z'),
        outcome: 'entered',
      },
    ],
    error: { attempt: 1, code, retryable: code === 'RETRY', outcome: 'rolledBack' },
  }
  const ctx = { executionId: job, attempt: 2, signal: new AbortController().signal }
  const jobs = { fence: vi.fn(async () => true), enqueue: vi.fn() }
  const workflows = {
    read: vi.fn(async () => structuredClone(run)),
    save: vi.fn(),
    closeSignals: vi.fn(),
  }
  const services = {
    modules: { getWorkflow: () => undefined },
    api: { transaction: (work) => work({}, { jobs, workflows }) },
  }
  return { run, jobs, workflows, deliver: () => resume(services, run.id, ctx) }
}

test('recovery retains a terminal sibling failure instead of replaying the interrupted join', async () => {
  const { jobs, workflows, deliver, run } = interrupted('ACTION_FAILED')
  await deliver()
  expect(jobs.enqueue).not.toHaveBeenCalled()
  expect(workflows.closeSignals).toHaveBeenCalledWith(run.id)
  expect(workflows.save).toHaveBeenCalledWith(
    expect.objectContaining({
      status: 'failed',
      job: null,
      error: { attempt: 1, code: 'ACTION_FAILED', retryable: false, outcome: 'rolledBack' },
      attempts: [run.attempts[0], { ...run.attempts[1], outcome: 'interrupted' }],
    }),
  )
})

test('retryable sibling failure schedules one delayed continuation linked to the saved run', async () => {
  const { jobs, workflows, deliver, run } = interrupted('RETRY')
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'))
    await deliver()
    const [saved] = workflows.save.mock.calls[0]
    expect(saved.status).toBe('queued')
    expect(saved.job).not.toBe(run.job)
    expect(saved).not.toHaveProperty('error')
    expect(jobs.enqueue).toHaveBeenCalledOnce()
    expect(jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        id: saved.job,
        name: 'workflows.resume',
        input: { id: run.id },
        scheduledAt: '2026-03-04T12:00:01.000Z',
      }),
    )
    expect(workflows.closeSignals).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

test('an uncertain external effect takes precedence over a sibling retry and requires reconciliation', async () => {
  const { jobs, workflows, deliver, run } = interrupted('RETRY')
  run.commands[1] = { key: 'right', mode: 'external', entered: true, done: false }
  await deliver()
  expect(jobs.enqueue).not.toHaveBeenCalled()
  const [saved] = workflows.save.mock.calls[0]
  expect(saved.status).toBe('reconcile')
  expect(saved.attempts[1].outcome).toBe('unknown')
})

test('stale deliveries cannot modify the journal and store failures stay retryable without exposing details', async () => {
  const { jobs, workflows, deliver } = interrupted('RETRY')
  jobs.fence.mockResolvedValueOnce(false)
  await deliver()
  workflows.read.mockRejectedValueOnce(new Error('private storage detail'))
  await expect(deliver()).rejects.toMatchObject({
    message: 'Workflow delivery interrupted.',
    options: { retryable: true, code: 'WORKFLOW_DELIVERY' },
  })
  expect(jobs.enqueue).not.toHaveBeenCalled()
  expect(workflows.save).not.toHaveBeenCalled()
  expect(workflows.closeSignals).not.toHaveBeenCalled()
})

test('an interrupted delivery without a recorded failure rechecks the workflow definition before replay', async () => {
  const { jobs, workflows, deliver, run } = interrupted()
  delete run.error
  run.name = 'retired.import'
  run.version = 1
  run.attempts.shift()
  run.commands.shift()
  await deliver()
  expect(jobs.enqueue).not.toHaveBeenCalled()
  expect(workflows.save).toHaveBeenCalledWith(
    expect.objectContaining({
      status: 'failed',
      error: expect.objectContaining({ code: 'INCOMPATIBLE' }),
      job: null,
    }),
  )
})
