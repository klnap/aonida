import { expect, test } from 'vite-plus/test'
import { inspectStoredAudioVideo } from './inspect.js'

// One second of unsigned 8-bit mono PCM at 8 kHz.
function wave() {
  const file = Buffer.alloc(8044, 128)
  file.write('RIFF', 0)
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(8000, 24)
  file.writeUInt32LE(8000, 28)
  file.writeUInt16LE(1, 32)
  file.writeUInt16LE(8, 34)
  file.write('data', 36)
  file.writeUInt32LE(8000, 40)
  return file
}
function storage(file, cut = 0) {
  const streams = []
  const adapter = {
    capabilities: { rangeReads: true },
    async get({ start, end }) {
      const body = new Blob([file.subarray(start, Math.max(start, end + 1 - cut))]).stream()
      streams.push(body)
      return { body }
    },
  }
  return { adapter, streams }
}
test('media inspection releases each range reader after identifying a PCM recording', async () => {
  const file = wave()
  const { adapter, streams } = storage(file)
  const result = await inspectStoredAudioVideo(adapter, 'recording', file.length)
  expect(result.trackCount).toBe(1)
  expect(result.duration).toBeCloseTo(1)
  expect(streams.length).toBeGreaterThan(0)
  expect(streams.every((stream) => !stream.locked)).toBe(true)
})
test('truncated metadata ranges leave no readers locked or fabricated track details', async () => {
  const file = wave()
  const { adapter, streams } = storage(file, 1)
  expect(await inspectStoredAudioVideo(adapter, 'recording', file.length)).toEqual({})
  expect(streams.length).toBeGreaterThan(0)
  expect(streams.every((stream) => !stream.locked)).toBe(true)
})
