// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { MediaPlayer } from './player.js'

// Keep native media elements and events, replacing only the lazy control library.
vi.mock('media-chrome', () => ({}))
vi.mock('media-chrome/react', () => ({ MediaController: ({ children }) => children }))

let root
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function player() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const render = (type, ambient = true) =>
    act(async () =>
      root.render(
        h(MediaPlayer, { media: h(type, { src: '/preview' }), controls: false, ambient }),
      ),
    )
  await render('video')
  const [layer, source] = document.querySelectorAll('video')
  expect(layer.muted).toBe(true)
  expect(layer.getAttribute('aria-hidden')).toBe('true')
  play.mockClear()
  pause.mockClear()
  return { source, layer, play, pause, render }
}
test('replacing video with audio at the same address detaches the ambient playback layer', async () => {
  const { render, layer, source, play } = await player()
  await render('audio')
  expect(layer.isConnected).toBe(false)
  expect(layer.hasAttribute('src')).toBe(false)
  source.dispatchEvent(new Event('play'))
  expect(play).not.toHaveBeenCalled()
})

test('ambient playback follows source position, rate, visibility, URL removal and cleanup', async () => {
  const { source, layer, play, pause, render } = await player()
  source.currentTime = 12
  source.playbackRate = 1.5
  source.dispatchEvent(new Event('play'))
  expect(layer.currentTime).toBe(12)
  expect(layer.playbackRate).toBe(1.5)
  expect(play.mock.contexts).toEqual([layer])
  source.currentTime = 12.1
  source.dispatchEvent(new Event('timeupdate'))
  expect(layer.currentTime).toBe(12)
  source.currentTime = 33
  source.dispatchEvent(new Event('seeked'))
  expect(layer.currentTime).toBe(33)
  vi.spyOn(document, 'visibilityState', 'get')
    .mockReturnValueOnce('hidden')
    .mockReturnValue('visible')
  vi.spyOn(source, 'paused', 'get').mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(pause.mock.contexts).toContain(layer)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(play).toHaveBeenCalledTimes(2)
  source.removeAttribute('src')
  source.dispatchEvent(new Event('emptied'))
  expect(layer.hasAttribute('src')).toBe(false)
  source.src = '/replacement'
  source.dispatchEvent(new Event('loadedmetadata'))
  expect(layer.src).toBe(source.src)
  await render('video', false)
  expect(layer.isConnected).toBe(false)
  pause.mockClear()
  source.dispatchEvent(new Event('pause'))
  expect(pause).not.toHaveBeenCalled()
})
