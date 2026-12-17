// Feed a browser bundle of the production processor to an isolated Chromium page.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [tools, bundle] = process.argv.slice(2)
const { chromium } = createRequire(resolve(tools, 'package.json'))('playwright')
const script = readFileSync(bundle, 'utf8')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://image.test') return route.abort()
    return route.fulfill(
      url.pathname === '/processor.js'
        ? { contentType: 'text/javascript', body: script }
        : { contentType: 'text/html', body: '<!doctype html><title>Media fixture</title>' },
    )
  })
  await page.goto('https://image.test/')
  const result = await page.evaluate(async () => {
    const { processImageInBrowser: process } = await import('/processor.js')
    // Four opaque columns, two rows. A crop can be distinguished from its mirror.
    const input = new OffscreenCanvas(4, 2)
    const source = input.getContext('2d')
    for (const [x, color] of ['red', 'lime', 'blue', 'white'].entries()) {
      source.fillStyle = color
      source.fillRect(x, 0, 1, 2)
    }
    const blob = await input.convertToBlob()
    const base = { kind: 'image', output: { format: 'image/png' } }
    async function pixels(recipe) {
      const out = await createImageBitmap(await process(blob, { ...base, ...recipe }))
      try {
        const { width, height } = out
        const context = new OffscreenCanvas(width, height).getContext('2d')
        context.drawImage(out, 0, 0)
        return { width, height, rgba: [...context.getImageData(0, 0, width, height).data] }
      } finally {
        out.close()
      }
    }
    const signal = new AbortController()
    const progress = []
    const cancelled = await process(blob, base, {
      signal: signal.signal,
      onProgress(value) {
        progress.push(value)
        if (value >= 0.5) signal.abort()
      },
    }).then(
      () => false,
      (error) => error.name === 'AbortError',
    )
    const early = new AbortController()
    const reason = new Error('editor closed')
    const cancelledBeforeDecode = await process(new Blob(['not an image']), base, {
      signal: early.signal,
      onProgress: () => early.abort(reason),
    }).then(
      () => false,
      (error) => error === reason,
    )
    const webp = await process(blob, { ...base, output: { format: 'image/webp', quality: 0.9 } })
    const adjusted = await pixels({ saturation: 0 })
    const left = { x: 0, y: 0, width: 0.5, height: 1 }
    return {
      cancelled,
      cancelledBeforeDecode,
      encoded: { type: webp.type, signature: await webp.slice(8, 12).text() },
      adjusted,
      progress,
      cover: await pixels({ resize: { width: 2, height: 2, fit: 'cover' } }),
      contain: await pixels({ resize: { width: 4, height: 4, fit: 'contain' } }),
      mirror: await pixels({ crop: left, flipHorizontal: true }),
      rotated: await pixels({
        rotation: 1,
        crop: { x: 0, y: 0, width: 1, height: 0.5 },
        flipVertical: true,
      }),
      edge: await pixels({ crop: { x: 0.95, y: 0.95, width: 0.05, height: 0.05 } }),
    }
  })
  assert.ok(result.cancelled && result.progress.length && !result.progress.includes(1))
  assert.ok(result.cancelledBeforeDecode)
  assert.deepEqual(result.encoded, { type: 'image/webp', signature: 'WEBP' })
  for (let i = 0; i < result.adjusted.rgba.length; i += 4) {
    const [r, g, b, a] = result.adjusted.rgba.slice(i, i + 4)
    assert.ok(r === g && g === b && a === 255)
  }
  const red = [255, 0, 0, 255],
    green = [0, 255, 0, 255],
    white = [255, 255, 255, 255]
  const blue = [0, 0, 255, 255]
  const row = [...red, ...green, ...blue, ...white]
  const padding = Array(16).fill(0)
  assert.deepEqual(result.cover, {
    width: 2,
    height: 2,
    rgba: [...green, ...blue, ...green, ...blue],
  })
  assert.deepEqual(result.contain, {
    width: 4,
    height: 4,
    rgba: [...padding, ...row, ...row, ...padding],
  })
  assert.deepEqual(result.mirror, {
    width: 2,
    height: 2,
    rgba: [...green, ...red, ...green, ...red],
  })
  assert.deepEqual(result.rotated, {
    width: 2,
    height: 2,
    rgba: [...green, ...green, ...red, ...red],
  })
  assert.deepEqual(result.edge, { width: 1, height: 1, rgba: white })
  console.log('Chromium image processing passed', browser.version())
} finally {
  await browser.close()
}
