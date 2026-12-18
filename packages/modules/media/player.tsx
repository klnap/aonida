import { Suspense, cloneElement, createElement, lazy, useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { defaultMediaPlayerLabels } from './player-labels.js'

export type MediaPlayerLabels = {
  readonly playPause: string
  readonly play?: string
  readonly pause?: string
  readonly seek: string
  readonly muteUnmute: string
  readonly mute?: string
  readonly unmute?: string
  readonly volume: string
  readonly playbackSpeed: string
  readonly fullscreen: string
  readonly enterFullscreen?: string
  readonly exitFullscreen?: string
}

const MediaChromePlayer = lazy(async () => {
  await import('media-chrome')
  const chrome = await import('media-chrome/react')
  function Loaded({ media, className, controls, labels }: { media: ReactElement<any>; className?: string; controls: boolean; labels: MediaPlayerLabels }) {
    return createElement(chrome.MediaController, { className: `block min-w-0 leading-normal
      [--media-background-color:var(--color-ui-bg-subtle)] [--media-control-background:var(--color-ui-bg-base)]
      [--media-control-hover-background:var(--color-ui-bg-base-hover)] [--media-text-color:var(--color-ui-fg-base)]
      [--media-range-bar-color:var(--color-ui-border-interactive)] [--media-range-track-background:var(--color-ui-border-base)]
      [&>video]:block [&>video]:h-auto [&>video]:w-full [&>video]:max-w-full [&>video]:object-cover
      [&>audio]:block [&>audio]:w-full [&>audio]:max-w-full ${className ?? ''}`,
      ...(media.type === 'audio' ? { audio: true } : {}) },
      cloneElement(media, { slot: 'media' }),
      controls ? createElement(chrome.MediaControlBar, { className: '[--media-control-padding:7px] [--media-control-height:34px] text-ui-fg-base' },
        createElement(chrome.MediaPlayButton, { 'aria-label': labels.playPause },
          createElement('span', { slot: 'tooltip-play' }, labels.play ?? defaultMediaPlayerLabels.play),
          createElement('span', { slot: 'tooltip-pause' }, labels.pause ?? defaultMediaPlayerLabels.pause),
        ),
        createElement(chrome.MediaTimeRange, { 'aria-label': labels.seek, className: 'min-w-11 flex-1' }),
        createElement(chrome.MediaTimeDisplay, { showDuration: true, noToggle: true }),
        createElement(chrome.MediaMuteButton, { 'aria-label': labels.muteUnmute },
          createElement('span', { slot: 'tooltip-mute' }, labels.mute ?? defaultMediaPlayerLabels.mute),
          createElement('span', { slot: 'tooltip-unmute' }, labels.unmute ?? defaultMediaPlayerLabels.unmute),
        ),
        createElement(chrome.MediaVolumeRange, { 'aria-label': labels.volume, className: 'w-18' }),
        createElement(chrome.MediaPlaybackRateButton, { 'aria-label': labels.playbackSpeed, className: 'min-w-11' },
          createElement('span', { slot: 'tooltip-content' }, labels.playbackSpeed),
        ),
        createElement(chrome.MediaFullscreenButton, { 'aria-label': labels.fullscreen },
          createElement('span', { slot: 'tooltip-enter' }, labels.enterFullscreen ?? defaultMediaPlayerLabels.enterFullscreen),
          createElement('span', { slot: 'tooltip-exit' }, labels.exitFullscreen ?? defaultMediaPlayerLabels.exitFullscreen),
        ),
      ) : null,
    )
  }
  return { default: Loaded }
})

/** Shared controls around native media; Media Chrome and its controls load only when a player is rendered. */
export function MediaPlayer({ media, className, controls = true, labels = defaultMediaPlayerLabels, ambient = false }: {
  readonly media: ReactElement<any>
  readonly className?: string
  readonly controls?: boolean
  readonly labels?: MediaPlayerLabels
  readonly ambient?: boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const renderedMedia = ambient && media.type === 'video'
    ? cloneElement(media, { className: `${media.props.className ?? ''} transition-transform motion-reduce:transition-none`, style: { ...media.props.style, transform: 'scale(.88)' } })
    : media
  const fallback = cloneElement(renderedMedia, { controls: true, className: `block w-full max-w-full ${renderedMedia.props.className ?? ''}` })
  const mediaSource = typeof media.props.src === 'string' ? media.props.src : undefined
  const poster = typeof media.props.poster === 'string' ? media.props.poster : undefined
  useEffect(() => {
    if (!ambient || !container.current) return
    let sourceVideo: HTMLVideoElement | undefined
    let glow: HTMLVideoElement | undefined
    let detach: (() => void) | undefined
    const syncSource = (source: HTMLVideoElement, layer = glow) => {
      if (!layer) return
      const sourceUrl = source.getAttribute('src') ? source.src : source.querySelector<HTMLSourceElement>('source[src]')?.src
      if (sourceUrl && layer.src !== sourceUrl) {
        layer.pause()
        layer.src = sourceUrl
        layer.load()
      } else if (!sourceUrl && layer.hasAttribute('src')) {
        layer.pause()
        layer.removeAttribute('src')
        layer.load()
      }
    }
    const attach = () => {
      const video = [...container.current!.querySelectorAll('video')].find(element => !element.hasAttribute('data-ambient-layer'))
      if (!video) { detach?.(); detach = undefined; return }
      if (video === sourceVideo) { syncSource(video, glow); return }
      detach?.()
      sourceVideo = video
      glow = video.cloneNode(true) as HTMLVideoElement
      glow.dataset.ambientLayer = ''
      glow.controls = false
      glow.muted = true
      glow.loop = true
      glow.playsInline = true
      glow.tabIndex = -1
      glow.setAttribute('aria-hidden', 'true')
      glow.className = 'pointer-events-none absolute inset-[8%] z-0 h-[84%] w-[84%] scale-[1.04] rounded-2xl object-cover opacity-55 blur-[28px] saturate-[1.35]'
      container.current!.prepend(glow)
      const syncPosition = () => {
        if (glow && Number.isFinite(video.currentTime) && Math.abs(glow.currentTime - video.currentTime) > .4) {
          try { glow.currentTime = video.currentTime } catch { /* Wait for the clone metadata before seeking. */ }
        }
        if (glow) glow.playbackRate = video.playbackRate
      }
      const onReady = () => { syncSource(video, glow); syncPosition(); if (!video.paused) void glow?.play().catch(() => undefined) }
      const onPlay = () => { syncSource(video, glow); syncPosition(); void glow?.play().catch(() => undefined) }
      const onPause = () => glow?.pause()
      const onSeeked = () => syncPosition()
      video.addEventListener('loadedmetadata', onReady)
      video.addEventListener('play', onPlay)
      video.addEventListener('pause', onPause)
      video.addEventListener('ended', onPause)
      video.addEventListener('seeked', onSeeked)
      video.addEventListener('timeupdate', onSeeked)
      video.addEventListener('ratechange', onSeeked)
      video.addEventListener('loadstart', onReady)
      video.addEventListener('emptied', onReady)
      glow.addEventListener('loadedmetadata', onReady)
      glow.load()
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) onReady()
      detach = () => {
        glow?.pause()
        video.removeEventListener('loadedmetadata', onReady)
        video.removeEventListener('play', onPlay)
        video.removeEventListener('pause', onPause)
        video.removeEventListener('ended', onPause)
        video.removeEventListener('seeked', onSeeked)
        video.removeEventListener('timeupdate', onSeeked)
        video.removeEventListener('ratechange', onSeeked)
        video.removeEventListener('loadstart', onReady)
        video.removeEventListener('emptied', onReady)
        glow?.removeEventListener('loadedmetadata', onReady)
        if (glow) {
          glow.removeAttribute('src')
          glow.querySelectorAll('source').forEach(source => source.removeAttribute('src'))
          glow.load()
          glow.remove()
        }
        glow = undefined
        sourceVideo = undefined
      }
    }
    const onVisibility = () => {
      if (!sourceVideo || !glow) return
      if (document.visibilityState === 'hidden') glow.pause()
      else if (!sourceVideo.paused) {
        try { glow.currentTime = sourceVideo.currentTime } catch { /* Wait for the clone metadata before seeking. */ }
        void glow.play().catch(() => undefined)
      }
    }
    const observer = new MutationObserver(attach)
    observer.observe(container.current, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] })
    attach()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      observer.disconnect()
      detach?.()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ambient, mediaSource, poster])
  // Keep the public renderer usable with renderToString and on non-hydrated HTML pages.
  // On the client, the same native element is the Suspense fallback while Media Chrome loads.
  if (typeof window === 'undefined') return fallback
  const player = createElement(Suspense, { fallback }, createElement(MediaChromePlayer, { media: renderedMedia, controls, labels, ...(className ? { className } : {}) }))
  return ambient
    ? createElement('div', { ref: container, className: `relative isolate overflow-hidden ${className ?? ''}` },
      createElement('div', { className: 'relative z-10' }, player),
    )
    : player
}
