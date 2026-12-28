import { expect, test } from 'vite-plus/test'
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createServerMediaProcessor } from '../index.js'

const sound = { codec_type: 'audio', codec_name: 'aac' }
const picture = { codec_type: 'video', width: 640, height: 360, codec_name: 'h264' }
const metadata = (streams, duration = 8) => ({ format: { duration: String(duration) }, streams })
const video = { kind: 'video', output: { format: 'video/mp4' } }
const audio = { kind: 'audio', output: { format: 'audio/mpeg' } }
const source = new Blob(['original'])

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
}else if(config.fail){
 console.error('encoding failed')
 process.exitCode=2
}else{
 fs.writeFileSync(target,config.empty?'':'encoded')
}
`
    for (const path of Object.values(tools)) await writeFile(path, program, { mode: 0o700 })
    const history = async () =>
      (await readFile(calls, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    await exercise(createServerMediaProcessor(tools), configure, history, { root, config })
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
