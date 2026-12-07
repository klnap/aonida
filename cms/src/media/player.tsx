import { Suspense, cloneElement, createElement, lazy } from 'react'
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
export function MediaPlayer({ media, className, controls = true, labels = defaultMediaPlayerLabels }: {
  readonly media: ReactElement<any>
  readonly className?: string
  readonly controls?: boolean
  readonly labels?: MediaPlayerLabels
}) {
  const fallback = cloneElement(media, { controls: true, className: `block w-full max-w-full ${media.props.className ?? ''}` })
  // Keep the public renderer usable with renderToString and on non-hydrated HTML pages.
  // On the client, the same native element is the Suspense fallback while Media Chrome loads.
  if (typeof window === 'undefined') return fallback
  return createElement(Suspense, { fallback }, createElement(MediaChromePlayer, { media, controls, labels, ...(className ? { className } : {}) }))
}
