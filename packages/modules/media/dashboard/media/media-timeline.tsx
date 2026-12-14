import { useRef } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { formatDuration } from 'aonida/dashboard/components/dashboard-format.js'
import { cn } from 'tailwind-variants/merge'

export interface MediaTimelineProps {
  readonly kind: 'image' | 'video' | 'audio'
  /** Total presentation duration in seconds. A nonpositive duration renders a disabled timeline. */
  readonly duration: number
  /** Current playback position in seconds. */
  readonly currentTime: number
  readonly onSeek: (seconds: number) => void
  /** Inclusive start/exclusive end trim points in seconds. */
  readonly trim?: { readonly start: number; readonly end: number }
  readonly onTrimChange?: (trim: { readonly start: number; readonly end: number }) => void
  /** Optional frame previews on the presentation time axis. */
  readonly frames?: readonly { readonly time: number; readonly url: string }[]
  /** Optional normalized sample amplitudes in the range 0–1. */
  readonly samples?: readonly number[]
  readonly disabled?: boolean
  /** Localized accessible names for the seek control and optional trim handles. */
  readonly labels: {
    readonly seek: string
    readonly trimStart: string
    readonly trimEnd: string
  }
}

type TrimPart = 'start' | 'end'
type DragState = {
  readonly pointerId: number
  readonly part: TrimPart
  readonly initial: { readonly start: number; readonly end: number }
}

const MAX_FILMSTRIP_FRAMES = 36
const MAX_WAVEFORM_BARS = 144
const MIN_TRIM_SECONDS = 0.1

/**
 * Shared seek/trim visualization for media editors. It owns no playback state:
 * callers provide the position and receive seek/trim changes. Timeline labels
 * are required so the feature does not ship hardcoded accessibility strings.
 */
export function MediaTimeline({ kind, duration, currentTime, onSeek, trim, onTrimChange, frames, samples, disabled = false, labels }: MediaTimelineProps) {
  const { i18n } = useTranslation('dashboard')
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | undefined>(undefined)
  const validDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  const safeCurrent = clamp(Number.isFinite(currentTime) ? currentTime : 0, 0, validDuration)
  const minSpan = Math.min(MIN_TRIM_SECONDS, validDuration)
  const safeTrim = trim && validDuration > 0 ? {
    start: clamp(Number.isFinite(trim.start) ? trim.start : 0, 0, Math.max(0, clamp(Number.isFinite(trim.end) ? trim.end : validDuration, minSpan, validDuration) - minSpan)),
    end: clamp(Number.isFinite(trim.end) ? trim.end : validDuration, minSpan, validDuration),
  } : undefined
  const hasTrim = !!safeTrim && !!onTrimChange && validDuration > MIN_TRIM_SECONDS
  const start = safeTrim?.start ?? 0
  const end = safeTrim?.end ?? validDuration
  const progress = validDuration ? safeCurrent / validDuration * 100 : 0
  const selectionStart = validDuration ? start / validDuration * 100 : 0
  const selectionWidth = validDuration ? Math.max(0, end - start) / validDuration * 100 : 0
  const isDisabled = disabled || !validDuration
  const time = (seconds: number) => formatDuration(seconds, i18n.language)
  const visibleFrames = kind === 'video'
    ? sampleEvenly((frames ?? []).filter(frame => Number.isFinite(frame.time) && frame.url.length > 0 && frame.url.length <= 2048), MAX_FILMSTRIP_FRAMES)
    : []
  const visibleSamples = kind === 'audio'
    ? sampleEvenly((samples ?? []).filter(Number.isFinite), MAX_WAVEFORM_BARS)
    : []

  function finishTrim(element: HTMLButtonElement, commit: boolean) {
    const active = drag.current
    if (!active) return
    drag.current = undefined
    delete element.dataset.active
    if (element.hasPointerCapture(active.pointerId)) element.releasePointerCapture(active.pointerId)
    if (!commit) onTrimChange?.({ ...active.initial })
  }

  function updateTrim(part: TrimPart, seconds: number) {
    if (!safeTrim || !onTrimChange) return
    const next = part === 'start'
      ? { start: clamp(seconds, 0, Math.max(0, safeTrim.end - minSpan)), end: safeTrim.end }
      : { start: safeTrim.start, end: clamp(seconds, Math.min(validDuration, safeTrim.start + minSpan), validDuration) }
    onTrimChange(next)
  }

  function trimPointerDown(event: PointerEvent<HTMLButtonElement>, part: TrimPart) {
    if (isDisabled || !hasTrim || event.button !== 0 || drag.current) return
    event.preventDefault()
    const handle = event.currentTarget
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, part, initial: { start, end } }
    handle.dataset.active = 'true'
  }

  function trimPointerMove(event: PointerEvent<HTMLButtonElement>, part: TrimPart) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId || active.part !== part || !track.current) return
    const bounds = track.current.getBoundingClientRect()
    if (bounds.width <= 0) return
    updateTrim(part, clamp((event.clientX - bounds.left) / bounds.width, 0, 1) * validDuration)
  }

  function trimKeyDown(event: KeyboardEvent<HTMLButtonElement>, part: TrimPart) {
    if (!safeTrim || !onTrimChange || isDisabled || drag.current) return
    const value = part === 'start' ? safeTrim.start : safeTrim.end
    const minimum = part === 'start' ? 0 : Math.min(validDuration, safeTrim.start + minSpan)
    const maximum = part === 'start' ? Math.max(0, safeTrim.end - minSpan) : validDuration
    const step = event.shiftKey ? 1 : 0.1
    const next = event.key === 'Home' ? minimum
      : event.key === 'End' ? maximum
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? value - step
          : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? value + step : undefined
    if (next === undefined) return
    event.preventDefault()
    updateTrim(part, next)
  }

  const thumb = (part: TrimPart) => {
    if (!safeTrim || !onTrimChange) return null
    const value = part === 'start' ? start : end
    const minimum = part === 'start' ? 0 : Math.min(validDuration, start + minSpan)
    const maximum = part === 'start' ? Math.max(0, end - minSpan) : validDuration
    return <button
      type="button"
      role="slider"
      tabIndex={isDisabled ? -1 : 0}
      aria-label={part === 'start' ? labels.trimStart : labels.trimEnd}
      aria-orientation="horizontal"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={value}
      aria-valuetext={time(value)}
      aria-disabled={isDisabled || undefined}
      disabled={isDisabled}
      className={cn(
        'absolute top-1/2 z-20 size-5 -translate-x-1/2 -translate-y-1/2 touch-none rounded-full border-2 border-ui-bg-base bg-ui-button-inverted shadow-sm outline-none transition-[box-shadow,transform] focus-visible:ring-2 focus-visible:ring-ui-border-interactive focus-visible:ring-offset-2 focus-visible:ring-offset-ui-bg-base active:scale-110 disabled:cursor-not-allowed',
      )}
      style={{ left: `${validDuration ? value / validDuration * 100 : 0}%` }}
      onPointerDown={event => trimPointerDown(event, part)}
      onPointerMove={event => trimPointerMove(event, part)}
      onPointerUp={event => { if (drag.current?.pointerId === event.pointerId) finishTrim(event.currentTarget, true) }}
      onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) finishTrim(event.currentTarget, false) }}
      onLostPointerCapture={event => {
        if (drag.current?.pointerId === event.pointerId) {
          delete event.currentTarget.dataset.active
          onTrimChange?.({ ...drag.current.initial })
          drag.current = undefined
        }
      }}
      onKeyDown={event => trimKeyDown(event, part)}
    />
  }

  return <div role="group" className="w-full min-w-0" aria-label={labels.seek}>
    <div ref={track} className="relative isolate flex h-9 min-w-0 items-center overflow-hidden rounded-md border border-ui-border-base bg-ui-bg-subtle/50">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        {visibleFrames.map((frame, index) => <img
          key={`${frame.time}:${index}`}
          src={frame.url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="absolute inset-y-0 h-full w-4 object-cover opacity-65"
          style={{ left: `${validDuration ? clamp(frame.time / validDuration * 100, 0, 100) : 0}%`, transform: 'translateX(-50%)' }}
        />)}
        {visibleSamples.length > 0 && <div className="absolute inset-1 flex items-center justify-between gap-px opacity-55">
          {visibleSamples.map((sample, index) => <span key={index} className="min-w-0 flex-1 rounded-full bg-ui-fg-base/60"
            style={{ height: `${Math.max(4, Math.round(clamp(Math.abs(sample), 0, 1) * 100))}%` }} />)}
        </div>}
      </div>
      {hasTrim && <>
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 border-x border-ui-button-inverted/70 bg-ui-button-inverted/10" style={{ left: `${selectionStart}%`, width: `${selectionWidth}%` }} />
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-ui-button-inverted/70" style={{ left: `${selectionStart}%` }} />
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-ui-button-inverted/70" style={{ left: `${selectionStart + selectionWidth}%` }} />
      </>}
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-ui-fg-base/70" style={{ left: `${progress}%` }} />
      <input
        type="range"
        min={0}
        max={validDuration || 1}
        step={0.01}
        value={safeCurrent}
        disabled={isDisabled}
        aria-label={labels.seek}
        aria-valuetext={`${time(safeCurrent)} / ${time(validDuration)}`}
        className="absolute inset-0 z-10 h-full w-full cursor-pointer appearance-none bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ui-border-interactive disabled:cursor-not-allowed [&::-webkit-slider-runnable-track]:h-full [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-ui-bg-base [&::-webkit-slider-thumb]:bg-ui-fg-base [&::-moz-range-track]:h-full [&::-moz-range-track]:bg-transparent [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-ui-bg-base [&::-moz-range-thumb]:bg-ui-fg-base"
        onChange={event => onSeek(clamp(Number(event.currentTarget.value), 0, validDuration))}
      />
      {hasTrim && thumb('start')}
      {hasTrim && thumb('end')}
    </div>
    <div className="mt-1 flex items-center justify-between gap-2 text-xs text-ui-fg-subtle tabular-nums">
      <output>{time(safeCurrent)}</output>
      {hasTrim && <span className="sr-only">{time(start)} – {time(end)}</span>}
      <output>{time(validDuration)}</output>
    </div>
  </div>
}

function sampleEvenly<T>(items: readonly T[], max: number): readonly T[] {
  if (items.length <= max) return items
  const result: T[] = []
  const stride = (items.length - 1) / (max - 1)
  for (let index = 0; index < max; index++) result.push(items[Math.round(index * stride)]!)
  return result
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
