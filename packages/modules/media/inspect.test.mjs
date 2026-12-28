import { expect, test } from 'vite-plus/test'
import { inspectStoredAudioVideo } from './inspect.js'

// One second of unsigned 8-bit stereo PCM at 8 kHz.
function wave() {
  const file = Buffer.alloc(16044, 128)
  file.write('RIFF', 0)
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(2, 22)
  file.writeUInt32LE(8000, 24)
  file.writeUInt32LE(16000, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(8, 34)
  file.write('data', 36)
  file.writeUInt32LE(16000, 40)
  return file
}
function storage(file, cut = 0) {
  const streams = []
  const adapter = {
    capabilities: { rangeReads: true },
    id: 'fixture',
    async stat(key) { return { key, contentType: 'audio/wav', filename: key, size: file.length, createdAt: '2026-01-01T00:00:00.000Z' } },
    async get({ start, end }) {
      const body = new Blob([file.subarray(start, Math.max(start, end + 1 - cut))]).stream()
      streams.push(body)
      return { body, start, end }
    },
  }
  return { adapter, streams }
}
test('media inspection releases each range reader after identifying a PCM recording', async () => {
  const file = wave()
  const { adapter, streams } = storage(file)
  const source = await adapter.stat('recording')
  const result = await inspectStoredAudioVideo(adapter, source)
  expect(result.details.trackCount).toBe(1)
  expect(result.details.channels).toBe(2)
  expect(result.details.sampleRate).toBe(8000)
  expect(result.details.duration).toBeCloseTo(1)
  expect(result.inspection.fields.duration.source).toBe('wave-header')
  expect(streams.length).toBeGreaterThan(0)
  expect(streams.every((stream) => !stream.locked)).toBe(true)
})
test('truncated metadata ranges leave no readers locked or fabricated track details', async () => {
  const file = wave()
  const { adapter, streams } = storage(file, 1)
  const result = await inspectStoredAudioVideo(adapter, await adapter.stat('recording'))
  expect(result.details.duration).toBeUndefined()
  expect(result.inspection.warnings).toContainEqual(expect.objectContaining({ code: 'read-failed' }))
  expect(streams.length).toBeGreaterThan(0)
  expect(streams.every((stream) => !stream.locked)).toBe(true)
})
