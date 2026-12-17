import { expect, test } from 'vite-plus/test'
import { renderMediaToHTML } from './html.js'
import { mediaGeometry, resolveRenderableMedia } from './render.js'

const asset = { model: 'postImages', assetId: 'post_images_00000000000000000000000000' }
const poster = { ...asset, assetId: 'post_images_00000000000000000000000001' }
const image = { kind: 'image', url: '/asset.png', width: 600, height: 400 }
const movie = { kind: 'video', url: 'https://example.test/clip.mp4', width: 800, height: 450 }

test('a caption and alternative text remain literal text across HTML delivery and unavailable media', () => {
  const caption = 'North <South> & West'
  const usage = { ...asset, caption, alt: 'Series "A" & "B"' }
  const html = renderMediaToHTML('image', usage, () => image)
  expect(html).toContain('North &lt;South&gt; &amp; West')
  expect(html).toContain('Series &quot;A&quot; &amp; &quot;B&quot;')
  const fallback = renderMediaToHTML('image', usage, () => null)
  expect(fallback).toContain('North &lt;South&gt; &amp; West')
  expect(fallback).not.toContain('src=')
})

test('incompatible resources and unsupported delivery locations never become media sources', () => {
  for (const candidate of [
    movie,
    { ...image, width: 0 },
    { ...image, height: Infinity },
    ...['//remote.test/x', 'file:///photo', 'relative.png', '/bad name', '/invalid\\photo'].map(
      (url) => ({ ...image, url }),
    ),
  ]) {
    expect(resolveRenderableMedia('image', asset, () => candidate)).toBeNull()
    expect(renderMediaToHTML('image', asset, () => candidate)).not.toContain('src=')
  }
  expect(resolveRenderableMedia('image', asset, () => image)).toEqual({ asset: image })
})

test('video delivery uses the validated poster and keeps playback when the poster disappears', () => {
  const usage = { ...asset, poster }
  let requested = 0
  const resolve = (ref) =>
    ref.assetId === poster.assetId ? (++requested === 1 ? image : null) : movie
  const html = renderMediaToHTML('video', usage, resolve)
  expect(html).toContain(movie.url)
  expect(html).toContain(image.url)
  const missing = renderMediaToHTML('video', usage, (ref) =>
    ref.assetId === poster.assetId ? null : movie,
  )
  expect(missing).toContain(movie.url)
  expect(missing).not.toContain(image.url)
})

test('crop geometry maps the normalized window to the correct aspect ratio and focal position', () => {
  const crop = { x: 0.25, y: 0.25, width: 0.75, height: 0.5 }
  const geometry = mediaGeometry(800, 600, { crop })
  expect(geometry.aspectRatio).toBe(2)
  expect(geometry.objectPosition).toBe('100.0000% 50.0000%')
  expect(mediaGeometry(800, 600).objectPosition).toBe('50.0000% 50.0000%')
})
