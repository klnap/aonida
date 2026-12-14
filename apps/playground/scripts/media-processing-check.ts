import { createAppServices } from 'aonida/internal'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { localStorage } from 'aonida'
import { postgres } from 'aonida/database/postgres'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

const ffmpegPath = process.env.AONIDA_FFMPEG_PATH
const ffprobePath = process.env.AONIDA_FFPROBE_PATH
if (!ffmpegPath?.startsWith('/') || !ffprobePath?.startsWith('/')) {
  throw new Error('Set AONIDA_FFMPEG_PATH and AONIDA_FFPROBE_PATH to administrator-provisioned absolute executable paths.')
}
const { createServerMediaProcessor } = await import('aonida/media/server-processing')
const processor = createServerMediaProcessor({ ffmpegPath, ffprobePath })

await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const mediaDirectory = join(storageDirectory, 'media')
  const fixtureDirectory = join(storageDirectory, 'fixtures')
  const processorTemp = join(storageDirectory, 'processor-tmp')
  await Promise.all([mkdir(mediaDirectory), mkdir(fixtureDirectory), mkdir(processorTemp)])
  process.env.TMPDIR = processorTemp
  const imagePath = join(fixtureDirectory, 'source.png')
  const audioPath = join(fixtureDirectory, 'source.wav')
  const videoPath = join(fixtureDirectory, 'source.webm')
  run(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=16x8:rate=1', '-frames:v', '1', '-y', imagePath])
  run(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-c:a', 'pcm_s16le', '-y', audioPath])
  run(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-threads', '1', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-y', videoPath])
  const imageBytes = await readFile(imagePath)
  const audioBytes = await readFile(audioPath)
  const videoBytes = await readFile(videoPath)
  const input = {
    ...config,
    database: postgres({ url, maxConnections: 4, migrations: { folder: join(import.meta.dir, '../migrations') } }),
    providers: { ...config.providers, storage: { ...config.providers?.storage, media: localStorage({ directory: mediaDirectory }) } }, media: { serverProcessor: processor },
  }
  let cms = await createAppServices(input)
  const results: { model: string; id: string; renditionId: string; original: Uint8Array; kind: 'image' | 'audio' | 'video' }[] = []
  try {
    const image = await cms.media.upload({ model: 'assets', filename: 'source.png', contentType: 'image/png', data: {}, body: new Blob([new Uint8Array(imageBytes)]).stream() })
    const imageGeometry = { kind: 'image' as const, crop: { x: .25, y: 0, width: .5, height: 1 }, rotation: 1 as const,
      flipHorizontal: true, flipVertical: true, resize: { width: 32, height: 32, fit: 'contain' as const }, output: { format: 'image/png' as const } }
    const imagePlain = await cms.media.createServerRendition({ model: 'assets', id: image.document.id, recipe: imageGeometry })
    const imageAdjusted = await cms.media.createServerRendition({ model: 'assets', id: image.document.id,
      recipe: { ...imageGeometry, brightness: 1.2, contrast: 1.15, saturation: .7, exposure: .25 } })
    for (const rendition of [imagePlain, imageAdjusted]) {
      assert.equal(rendition.file.width, 32)
      assert.equal(rendition.file.height, 32)
      results.push({ model: 'assets', id: image.document.id, renditionId: rendition.renditionId, original: imageBytes, kind: 'image' })
    }

    const audio = await cms.media.upload({ model: 'assets', filename: 'source.wav', contentType: 'audio/wav', data: {}, body: new Blob([new Uint8Array(audioBytes)]).stream() })
    const audioRendition = await cms.media.createServerRendition({ model: 'assets', id: audio.document.id,
      recipe: { kind: 'audio', trim: { start: .25, end: 1.25 }, gain: 1.5, fadeIn: .1, fadeOut: .1,
        output: { format: 'audio/wav', sampleRate: 44100, channels: 1 } } })
    assert.equal(audioRendition.file.audioCodec, 'pcm-s16')
    assert(Math.abs((audioRendition.file.duration ?? 0) - 1) < .05)
    results.push({ model: 'assets', id: audio.document.id, renditionId: audioRendition.renditionId, original: audioBytes, kind: 'audio' })

    const video = await cms.media.upload({ model: 'assets', filename: 'source.webm', contentType: 'video/webm', data: {}, body: new Blob([new Uint8Array(videoBytes)]).stream() })
    const videoRendition = await cms.media.createServerRendition({ model: 'assets', id: video.document.id,
      recipe: { kind: 'video', trim: { start: .25, end: 1.25 }, crop: { x: .1, y: .1, width: .8, height: .8 },
        rotation: 1, resize: { width: 96, height: 96, fit: 'cover' }, flipHorizontal: true, gain: 1.25, fadeIn: .1,
        output: { format: 'video/webm', quality: .7, frameRate: 15 } } })
    assert.equal(videoRendition.file.videoCodec, 'vp9')
    assert.equal(videoRendition.file.audioCodec, 'opus')
    assert.equal(videoRendition.file.width, 96)
    assert.equal(videoRendition.file.height, 96)
    assert(Math.abs((videoRendition.file.duration ?? 0) - 1) < .12)
    results.push({ model: 'assets', id: video.document.id, renditionId: videoRendition.renditionId, original: videoBytes, kind: 'video' })

    const posterBlob = await processor.captureVideoPoster(new Blob([new Uint8Array(videoBytes)], { type: 'video/webm' }), .5)
    assert.equal(posterBlob.type, 'image/jpeg')
    const posterBytes = new Uint8Array(await posterBlob.arrayBuffer())
    assert(posterBytes.byteLength > 1000)
    const poster = await cms.media.upload({ model: 'assets', filename: 'server-poster.jpg', contentType: 'image/jpeg', data: {}, body: posterBlob.stream() })
    assert.equal(poster.file.kind, 'image')
    assert.equal(poster.file.width, 160)
    assert.equal(poster.file.height, 90)
    const storedPoster = await cms.media.get({ model: 'assets', id: poster.document.id })
    assert(storedPoster)
    const posterPath = join(fixtureDirectory, 'server-poster.jpg')
    await writeFile(posterPath, new Uint8Array(await new Response(storedPoster.body).arrayBuffer()))
    const posterProbe = probeFile(posterPath)
    assert.equal(posterProbe.streams[0]?.width, 160)
    assert.equal(posterProbe.streams[0]?.height, 90)
    decodeFile(posterPath)

    const beforeCancellation = await readdir(processorTemp)
    const controller = new AbortController()
    const cancellation = processor.process(new Blob([new Uint8Array(videoBytes)], { type: 'video/webm' }),
      { kind: 'video', trim: { start: 0, end: 1.9 }, output: { format: 'video/webm' } }, { signal: controller.signal })
    const timer = setTimeout(() => controller.abort(new DOMException('Acceptance cancellation.', 'AbortError')), 25)
    await assert.rejects(cancellation, error => error instanceof Error && error.name === 'AbortError')
    clearTimeout(timer)
    assert.deepEqual(await readdir(processorTemp), beforeCancellation, 'cancelled processing removed its private temporary files')
    await assert.rejects(processor.process(new Blob([Buffer.from('invalid media')]), { kind: 'video', output: { format: 'video/webm' } }))
    assert.deepEqual(await readdir(processorTemp), beforeCancellation, 'failed probing removed its private temporary files')

    const decodedImages: Buffer[] = []
    for (const result of results) {
      const original = await cms.media.get({ model: result.model, id: result.id })
      assert(original)
      assert.deepEqual(Buffer.from(await new Response(original.body).arrayBuffer()), Buffer.from(result.original), 'server processing leaves original bytes unchanged')
      const rendition = await cms.media.get({ model: result.model, id: result.id, renditionId: result.renditionId })
      assert(rendition)
      const bytes = new Uint8Array(await new Response(rendition.body).arrayBuffer())
      assert.equal(bytes.byteLength, rendition.size)
      assert(bytes.byteLength > 0)
      const outputPath = join(fixtureDirectory, `${result.kind}-${result.id}.${result.kind === 'image' ? 'png' : result.kind === 'audio' ? 'wav' : 'webm'}`)
      await writeFile(outputPath, bytes)
      const probe = probeFile(outputPath)
      decodeFile(outputPath)
      if (result.kind === 'image') {
        assert.equal(probe.streams[0]?.codec_name, 'png')
        assert.equal(probe.streams[0]?.width, 32)
        assert.equal(probe.streams[0]?.height, 32)
        decodedImages.push(decodeImage(outputPath))
      } else if (result.kind === 'audio') {
        assert.equal(probe.streams[0]?.codec_type, 'audio')
        assert.equal(probe.streams[0]?.codec_name, 'pcm_s16le')
        assert.equal(Number(probe.streams[0]?.sample_rate), 44100)
        const pcm = decodeAudio(outputPath)
        const originalPath = join(fixtureDirectory, 'source.wav')
        const originalPcm = decodeAudio(originalPath)
        const loudness = (samples: Int16Array, sampleRate: number, start: number, end: number) => {
          let sum = 0
          const first = Math.floor(start * sampleRate), last = Math.min(samples.length, Math.floor(end * sampleRate))
          for (let index = first; index < last; index++) sum += samples[index]! ** 2
          return Math.sqrt(sum / Math.max(1, last - first))
        }
        const sourceRms = loudness(originalPcm, 48_000, .5, .9)
        const outputRms = loudness(pcm, 44_100, .25, .75)
        assert(Math.abs(outputRms / sourceRms - 1.5) < .12, 'server gain preserves the recipe linear multiplier')
        assert(loudness(pcm, 44_100, 0, .05) < outputRms * .4, 'server fade-in lowers the beginning')
        assert(loudness(pcm, 44_100, .95, 1) < outputRms * .4, 'server fade-out lowers the end')
      } else {
        assert.equal(probe.streams.find(stream => stream.codec_type === 'video')?.codec_name, 'vp9')
        assert.equal(probe.streams.find(stream => stream.codec_type === 'audio')?.codec_name, 'opus')
        assert.equal(probe.streams.find(stream => stream.codec_type === 'video')?.width, 96)
        assert.equal(probe.streams.find(stream => stream.codec_type === 'video')?.height, 96)
        assert(Math.abs(Number(probe.format.duration) - 1) < .12)
      }
    }
    assert.equal(decodedImages.length, 2)
    assert(decodedImages[0]!.some((value, index) => value !== decodedImages[1]![index]), 'image color recipe operations change the decoded pixels')
  } finally { await cms.close() }

  // Reopen against the same disposable database and durable fixture storage.
  cms = await createAppServices(input)
  try {
    for (const result of results) {
      const renditions = await cms.media.renditions({ model: result.model, id: result.id })
      assert(renditions.some(rendition => rendition.renditionId === result.renditionId), 'rendition metadata survives an application restart')
      const original = await cms.media.get({ model: result.model, id: result.id })
      assert(original)
      assert.deepEqual(Buffer.from(await new Response(original.body).arrayBuffer()), Buffer.from(result.original))
      const rendition = await cms.media.get({ model: result.model, id: result.id, renditionId: result.renditionId })
      assert(rendition)
      const body = new Uint8Array(await new Response(rendition.body).arrayBuffer())
      assert.equal(body.byteLength, rendition.size)
    }
    console.log('Server media processing passed: Sharp image, FFmpeg video/audio, poster extraction, verified renditions, original preservation, cancellation/failure cleanup, and PostgreSQL/filesystem restart persistence.')
  } finally { await cms.close() }
})

function run(executable: string, args: readonly string[]) {
  const result = spawnSync(executable, [...args], { encoding: 'utf8', timeout: 120_000 })
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr || `${executable} exited with ${result.status}.`)
}

function probeFile(path: string) {
  const result = spawnSync(ffprobePath!, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,sample_rate,channels', '-of', 'json', path], { encoding: 'utf8', timeout: 30_000 })
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr || 'ffprobe could not inspect the generated asset.')
  return JSON.parse(result.stdout) as { format: { duration: string }; streams: { codec_type: string; codec_name: string; width?: number; height?: number; sample_rate?: string; channels?: number }[] }
}

function decodeFile(path: string) { run(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-i', path, '-f', 'null', '-']) }

function decodeImage(path: string): Buffer {
  const result = spawnSync(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 30_000 })
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr.toString() || 'FFmpeg could not decode the generated image pixels.')
  return result.stdout
}

function decodeAudio(path: string): Int16Array {
  const result = spawnSync(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-i', path, '-vn', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 30_000 })
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr.toString() || 'FFmpeg could not decode the generated audio.')
  const bytes = new Uint8Array(result.stdout.byteLength)
  bytes.set(result.stdout)
  return new Int16Array(bytes.buffer)
}
