import { expect, test, vi } from 'vite-plus/test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServerMediaProcessor } from '../index.js'

test('poster admission rejects invalid inputs and cancellation before launching a tool', async () => {
  const options = { ffmpegPath: '/unused', ffprobePath: '/unused' }
  for (const name of Object.keys(options))
    expect(() => createServerMediaProcessor({ ...options, [name]: 'relative' })).toThrow(name)
  const processor = createServerMediaProcessor(options)
  expect(processor.identity).toBe('aonida-sharp-ffmpeg-v1')
  const video = new Blob(['synthetic'])
  for (const time of [NaN, -1, 601]) await expect(processor.captureVideoPoster(video, time)).rejects.toThrow(RangeError)
  await expect(processor.captureVideoPoster(new Blob(), 0)).rejects.toThrow(RangeError)
  const reason = new Error('cancelled')
  await expect(processor.captureVideoPoster(video, 0, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
})

test.runIf(process.platform === 'linux')('failed probe releases its slot and removes each temporary source', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'poster-test-'))
  vi.stubEnv('TMPDIR', directory)
  try {
    const processor = createServerMediaProcessor({ ffmpegPath: '/unused', ffprobePath: join(directory, 'missing') })
    const video = new Blob(['synthetic'])
    const first = processor.captureVideoPoster(video, 0)
    await expect(processor.captureVideoPoster(video, 0)).rejects.toThrow('single-job limit')
    await expect(first).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(directory)).toEqual([])
    await expect(processor.captureVideoPoster(video, 0)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(directory)).toEqual([])
  } finally {
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true, force: true })
  }
})
