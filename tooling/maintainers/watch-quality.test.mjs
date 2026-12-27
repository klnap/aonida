import { expect, test } from 'vite-plus/test'
import { watchQuality } from './watch-quality.mjs'

const sha = 'a'.repeat(40)
const run = {
  headSha: sha,
  headBranch: 'main',
  event: 'push',
  workflowName: 'Quality gates',
  databaseId: 7,
  status: 'completed',
  conclusion: 'success',
}
const noop = () => {}

test('reports transitions once and waits for exact success', async () => {
  const running = { ...run, status: 'queued', conclusion: '' }
  const queue = [undefined, running, running, run]
  const seen = []
  await watchQuality(
    'main',
    sha,
    () => queue.shift(),
    (state) => seen.push(state),
    noop,
  )
  expect(seen).toEqual(['Awaiting run', '7 queued', '7 completed success'])
})

test('fails closed on absent, failed, unrelated or unavailable checks', async () => {
  for (const result of [
    undefined,
    { ...run, conclusion: 'failure' },
    { ...run, headSha: 'b'.repeat(40) },
    { ...run, event: 'pull_request' },
  ])
    await expect(watchQuality('main', sha, () => result, noop, noop)).rejects.toThrow()
  await expect(
    watchQuality(
      'feat/test',
      sha,
      (event) => ({ ...run, event, headBranch: 'feat/test' }),
      noop,
      noop,
    ),
  ).resolves.toBeUndefined()
  await expect(
    watchQuality(
      'main',
      sha,
      () => {
        throw Error('offline')
      },
      noop,
      noop,
    ),
  ).rejects.toThrow('offline')
})

test('keeps watching a long matrix without repeating unchanged status or waiting forever', async () => {
  const running = { ...run, status: 'in_progress', conclusion: '' }
  const seen = []
  let probes = 0
  await watchQuality(
    'main',
    sha,
    () => (++probes === 80 ? run : running),
    (state) => seen.push(state),
    noop,
  )
  expect(seen).toEqual(['7 in_progress', '7 completed success'])
  let waits = 0
  await expect(
    watchQuality(
      'main',
      sha,
      () => running,
      noop,
      () => waits++,
    ),
  ).rejects.toThrow('timeout')
  expect(waits).toBe(120)
})
