import { expect, test } from 'vite-plus/test'
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServerMediaProcessor } from '../index.js'

const sound = { codec_type: 'audio', codec_name: 'aac' }
const picture = { codec_type: 'video', width: 640, height: 360, codec_name: 'h264' }
const metadata = (streams, duration = 8) => ({ format: { duration: String(duration) }, streams })
const video = { kind: 'video', output: { format: 'video/mp4' } }
const audio = { kind: 'audio', output: { format: 'audio/mpeg' } }
const source = new Blob(['original'])

test('rejects odd video dimensions before starting an encoder', () =>
  withTools(async (processor, _configure, history) => {
    await expect(processor.process(source, {
      ...video,
      output: { ...video.output, width: 91 },
    })).rejects.toThrow(/dimensions must be even/)
    expect((await history()).map(args => args[0])).toEqual(['-v'])
  }))

test('rounds the inferred axis to even pixels and verifies the encoded geometry', () =>
  withTools(async (processor, configure, history) => {
    await configure({ output: metadata([{ ...picture, width: 120, height: 68 }, sound]) })
    await processor.process(source, { ...video, output: { ...video.output, width: 120 } })
    expect((await history())[1].join(' ')).toContain('scale=120:68:')
  }))

// Real subprocess boundary, deterministic probe and encoder stand-ins. No codecs required.
async function withTools(exercise) {
  const root = await mkdtemp(join(tmpdir(), 'processing-test-'))
  try {
    const tools = { ffmpegPath: join(root, 'encode'), ffprobePath: join(root, 'probe') }
    const calls = join(root, 'calls')
    const config = join(root, 'config')
    const configure = async (options) =>
      writeFile(
        config,
        JSON.stringify({
          input: metadata([picture, sound]),
          output: metadata([picture, sound]),
          ...options,
        }),
      )
    await configure({})
    const program = `#!/usr/bin/env node
const fs=require('node:fs')
const args=process.argv.slice(2)
const target=args.at(-1)
const config=JSON.parse(fs.readFileSync(${JSON.stringify(config)},'utf8'))
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n')
      if(process.argv[1].endsWith('probe')){
 const data=target.endsWith('source.bin')?config.input:config.output
 process.stdout.write(typeof data==='string'?data:JSON.stringify(data))
}else if(config.stall){
 fs.writeFileSync(${JSON.stringify(config)}+'.pid',String(process.pid))
 setInterval(()=>{},1000)
}else if(config.outputSize){
 fs.writeFileSync(target,'')
 fs.truncateSync(target,config.outputSize)
}else if(config.fail){
 console.error('encoding failed')
 process.exitCode=2
}else{
 fs.writeFileSync(target,config.empty?'':'encoded')
}
`
    for (const path of Object.values(tools)) await writeFile(path, program, { mode: 0o700 })
    const history = async () => {
      try {
        return (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      } catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
    }
    await exercise(createServerMediaProcessor(tools), configure, history, { root, config, calls })
    for (const directory of new Set((await history()).map((args) => dirname(args.at(-1)))))
      await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('rotated source dimensions drive the crop and muted output must contain only video', () =>
  withTools(async (processor, configure, history) => {
    await configure({
      input: metadata([{ ...picture, side_data_list: [{ rotation: -90 }] }, sound]),
      output: metadata([picture], 4),
    })
    const recipe = {
      ...video,
      mute: true,
      trim: { start: 2, end: 6 },
      crop: { x: 0.25, y: 0, width: 0.5, height: 1 },
      flipHorizontal: true,
      output: { ...video.output, width: 90, frameRate: 24 },
    }
    const rotated = metadata([{ ...picture, side_data_list: [{ rotation: -90 }] }, sound])
    await configure({ input: rotated, output: metadata([{ ...picture, width: 90, height: 320 }], 4) })
    const progress = []
    const result = await processor.process(source, recipe, {
      onProgress: (value) => progress.push(value),
    })
    expect(result.type).toBe('video/mp4')
    expect(await result.text()).toBe('encoded')
    expect(progress.at(-1)).toBe(1)
    const args = (await history())[1]
    expect(args[args.indexOf('-ss') + 1]).toBe('2')
    expect(args[args.indexOf('-t') + 1]).toBe('4')
    expect(args[args.indexOf('-vf') + 1]).toContain('crop=180:640:90:0,hflip,scale=90:320')
    expect(args).toContain('-an')
    expect(args).not.toContain('-c:a')
    await configure({ input: rotated, output: metadata([picture], 4) })
    await expect(processor.process(source, recipe)).rejects.toThrow(/video dimensions/)
    await configure({ input: rotated, output: metadata([{ ...picture, width: 90, height: 320 }, sound], 4) })
    await expect(processor.process(source, recipe)).rejects.toThrow(/audio stream/)
  }))

test('rejects audio and video sources beyond the byte budget before materializing them', () =>
  withTools(async (processor, _configure, history) => {
    for (const recipe of [video, audio]) {
      let materialized = false
      const source = {
        size: 100 * 1024 * 1024 + 1,
        async arrayBuffer() {
          materialized = true
          throw new Error('an over-budget source must not be read')
        },
      }
      await expect(processor.process(source, recipe)).rejects.toThrow(/100 MB/)
      expect(materialized).toBe(false)
    }
    expect(await history()).toEqual([])
  }))

test('rejects output beyond the return-memory limit before reading the file', () =>
  withTools(async (processor, configure) => {
    await configure({ outputSize: 500 * 1024 * 1024 + 1 })
    await expect(processor.process(source, video)).rejects.toThrow(/500 MB output limit/)
  }))

test('trim-relative fades and audio output parameters reach the encoder', () =>
  withTools(async (processor, configure, history) => {
    await configure({ output: metadata([{ ...sound, codec_name: 'mp3' }], 5) })
    const result = await processor.process(source, {
      ...audio,
      trim: { start: 2, end: 7 },
      gain: 0.5,
      normalizeLoudness: -16,
      fadeIn: 1,
      fadeOut: 2,
      output: { ...audio.output, channels: 1, sampleRate: 44100, bitrate: 128000 },
    })
    expect(result.type).toBe('audio/mpeg')
    const args = (await history())[1]
    expect(args[args.indexOf('-af') + 1]).toBe(
      'volume=0.5,loudnorm=I=-16,afade=t=in:st=0:d=1,afade=t=out:st=3:d=2',
    )
    for (const [key, value] of Object.entries({
      '-ac': '1',
      '-ar': '44100',
      '-b:a': '128000',
      '-c:a': 'libmp3lame',
    }))
      expect(args[args.indexOf(key) + 1]).toBe(value)
  }))

test('invalid input metadata and impossible effects stop before encoding', () =>
  withTools(async (processor, configure, history) => {
    for (const [input, recipe, reason] of [
      ['invalid', video, /invalid metadata/],
      [metadata([picture], 601), video, /duration/],
      [metadata([{ ...picture, width: 1000000 }]), video, /dimensions/],
      [metadata([picture]), audio, /no audio/],
      [metadata([picture]), { ...video, gain: 2 }, /audio effect/],
      [metadata([sound]), { ...audio, trim: { start: 0, end: 10 } }, /trim range/],
    ]) {
      await configure({ input })
      await expect(processor.process(source, recipe)).rejects.toThrow(reason)
    }
    expect((await history()).every((args) => args.at(-1).endsWith('source.bin'))).toBe(true)
  }))

test('cancellation reaps the owned encoder before releasing its slot or temporary directory', () =>
  withTools(async (processor, configure, history, { config }) => {
    await configure({ stall: true })
    const controller = new AbortController()
    const cancelled = new Error('stop encoding')
    const active = processor.process(source, video, {
      signal: controller.signal,
    })
    const pidPath = config + '.pid'
    let pid
    for (let attempt = 0; attempt < 200; attempt++) {
      try { pid = Number(await readFile(pidPath, 'utf8')); break }
      catch { await new Promise(resolve => setTimeout(resolve, 10)) }
    }
    expect(pid).toBeGreaterThan(0)
    controller.abort(cancelled)
    await expect(active).rejects.toBe(cancelled)
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
    await configure({})
    const next = await processor.process(source, video)
    expect(await next.text()).toBe('encoded')
    expect((await history()).length).toBeGreaterThan(1)
  }),
)

test(
  'rejects invalid encoder output and releases the processing slot after every failure',
  () =>
    withTools(async (processor, configure) => {
      for (const [config, recipe, error] of [
        [{ fail: true }, video, /encoding failed/],
        [{ empty: true }, video, /empty/],
        [{ output: metadata([picture, sound], 9) }, video, /duration verification/],
        [{ output: metadata([{ ...picture, codec_name: 'vp9' }, sound]) }, video, /video stream/],
        [{ output: metadata([sound]) }, audio, /audio stream/],
      ]) {
        await configure(config)
        await expect(processor.process(source, recipe)).rejects.toThrow(error)
      }
      await configure({})
      const controller = new AbortController()
      const cancelled = new Error('cancel during probing')
      const active = processor.process(source, video, {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (fraction > 0.1) controller.abort(cancelled)
        },
      })
      await expect(processor.captureVideoPoster(source, 2)).rejects.toThrow(/single-job/)
      await expect(active).rejects.toBe(cancelled)
      await expect(processor.captureVideoPoster(source, 9)).rejects.toThrow(/exceeds/)
      const poster = await processor.captureVideoPoster(source, 2)
      expect(poster.type).toBe('image/jpeg')
      expect(await poster.text()).toBe('encoded')
    }),
  30000,
)

function makeWave(seconds = 1, sampleRate = 16_000) {
  const sampleCount = seconds * sampleRate
  const pcm = Buffer.alloc(sampleCount * 2)
  for (let index = 0; index < sampleCount; index++) {
    pcm.writeInt16LE(Math.round(Math.sin(index * 2 * Math.PI * 440 / sampleRate) * 12_000), index * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return new Blob([header, pcm], { type: 'audio/wav' })
}

function inspectMedia(ffprobePath, bytes, extension) {
  const directory = mkdtemp(join(tmpdir(), 'aonida-media-inspect-'))
  return directory.then(async root => {
    try {
      const input = join(root, `output.${extension}`)
      await writeFile(input, bytes)
      const result = spawnSync(ffprobePath, [
        '-v', 'error', '-show_entries',
        'format=duration:stream=codec_type,codec_name,width,height,sample_rate,channels',
        '-of', 'json', input,
      ], { encoding: 'utf8', timeout: 10_000 })
      if (result.error) throw result.error
      if (result.status !== 0) throw new Error(result.stderr || `ffprobe exited with ${result.status}`)
      return JSON.parse(result.stdout)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}

const realFfmpegPath = process.env.AONIDA_TEST_FFMPEG_PATH
const realFfprobePath = process.env.AONIDA_TEST_FFPROBE_PATH
test.skipIf(!realFfmpegPath || !realFfprobePath)('encodes real video geometry and a generated audio fixture', async () => {
  const processor = createServerMediaProcessor({ ffmpegPath: realFfmpegPath, ffprobePath: realFfprobePath })
  const videoBytes = await readFile(new URL('../../../../modules/media/fixtures/metadata-video.mp4', import.meta.url))
  const videoOutput = await processor.process(new Blob([videoBytes], { type: 'video/mp4' }), {
    kind: 'video',
    rotation: 1,
    crop: { x: 0, y: .25, width: 1, height: .5 },
    output: { format: 'video/mp4', width: 48, height: 48 },
  })
  const videoProbe = await inspectMedia(realFfprobePath, new Uint8Array(await videoOutput.arrayBuffer()), 'mp4')
  expect(videoProbe.streams).toEqual([
    expect.objectContaining({ codec_type: 'video', codec_name: 'h264', width: 48, height: 48 }),
  ])
  expect(Number(videoProbe.format.duration)).toBeGreaterThan(.8)
  expect(Number(videoProbe.format.duration)).toBeLessThan(1.1)

  const audioOutput = await processor.process(makeWave(), {
    kind: 'audio',
    trim: { start: .2, end: .8 },
    output: { format: 'audio/wav', sampleRate: 16_000, channels: 1 },
  })
  const audioProbe = await inspectMedia(realFfprobePath, new Uint8Array(await audioOutput.arrayBuffer()), 'wav')
  expect(audioProbe.streams).toEqual([
    expect.objectContaining({ codec_type: 'audio', codec_name: 'pcm_s16le', sample_rate: '16000', channels: 1 }),
  ])
  expect(Number(audioProbe.format.duration)).toBeGreaterThan(.55)
  expect(Number(audioProbe.format.duration)).toBeLessThan(.65)
})
