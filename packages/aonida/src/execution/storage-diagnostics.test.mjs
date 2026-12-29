import { expect, test, vi } from 'vite-plus/test'
import { declaredStorageChecks, inspectStorage, storageInventory } from './storage-diagnostics.js'

test('offline storage inventory distinguishes implicit purposes without provider calls', () => {
  const probe = vi.fn()
  expect(storageInventory({ media: { id: 'assets', probe } })).toEqual([
    { purpose: 'default', provider: 'local-default', source: 'framework-default', probe: 'not-run' },
    { purpose: 'media', provider: 'assets', source: 'explicit', probe: 'not-run' },
  ])
  expect(storageInventory({ default: { id: 'bucket', probe } })[1]).toMatchObject({ provider: 'bucket', source: 'inferred' })
  const checks = declaredStorageChecks(storageInventory({ default: { id: 'bucket', probe } }))
  expect(checks).toMatchObject([
    { capability: 'storage.default', status: 'unknown', evidence: 'not-probed', message: expect.stringContaining('bucket (explicit)') },
    { capability: 'storage.media', status: 'unknown', evidence: 'not-probed', message: expect.stringContaining('bucket (inferred)') },
  ])
  expect(probe).not.toHaveBeenCalled()
})

test('Doctor shares alias probes, aborts timed out reads and retains independent successes', async () => {
  vi.useFakeTimers()
  try {
    const success = vi.fn(async () => {})
    let signal
    const pending = inspectStorage({
      default: { id: 'assets', probe: success },
      archive: { id: 'reader', probe: async () => { throw Error('secret-sentinel') } },
      slow: { id: 'slow', probe: input => { signal = input; return new Promise(() => {}) } },
      private: { id: 'files' },
    })
    await vi.advanceTimersByTimeAsync(3001)
    const checks = await pending
    expect(signal.aborted).toBe(true)
    expect(success).toHaveBeenCalledTimes(1)
    expect(checks.map(check => [check.capability, check.status, check.evidence])).toEqual([
      ['storage.archive', 'unavailable', 'probed'], ['storage.default', 'healthy', 'probed'],
      ['storage.media', 'healthy', 'probed'], ['storage.private', 'unknown', 'not-probed'],
      ['storage.slow', 'unavailable', 'probed'],
    ])
    expect(JSON.stringify(checks)).not.toContain('secret-sentinel')
  } finally { vi.useRealTimers() }
})
