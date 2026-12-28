import { resolveUploadTarget } from './upload-target.js'
import { UploadDestination } from './upload-destination.js'
import { Icon, Button, Input, Select, Heading, Text, FocusModal } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { formatDuration, formatFileSize } from 'aonida/dashboard/components/dashboard-format.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { equalContent } from '@aonida/modules/browser'
import { OperationError } from '@aonida/modules/browser'
import { useBootstrap } from 'aonida/dashboard/api/dashboard-queries.js'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { mediaQueryKey, posterTarget } from 'aonida/dashboard/api/media-state.js'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PointerEvent } from 'react'
import { mediaGeometry } from '@aonida/modules/browser'
import { ChooseAssetModal } from './media-usage.js'
import { AssetUsagePreview } from './media-preview.js'
import { MediaTimeline } from './media-timeline.js'
import { normalizeMediaFraming, resolveMediaCrop } from '@aonida/modules/browser'
import type { MediaCrop, MediaFraming } from '@aonida/modules/browser'
import type { MediaEditorProps } from './media-editor-slot.js'
import type { DashboardDocument, DashboardMediaMetadata } from 'aonida/contracts/dashboard'
import { MediaPlayer } from '@aonida/modules/media/ui'
import { extractMediaFrame } from '@aonida/modules/browser'
import { DashboardMessageError, isDashboardMessage, message, messageText } from 'aonida/dashboard/i18n/errors.js'
import type { StandaloneMessageKey } from 'aonida/dashboard/i18n/errors.js'
import { dashboardActions, DashboardRequestError } from 'aonida/contracts/dashboard'

const ratios = [{ key: 'original', value: 0 }, { key: 'free', value: -1 }, { label: '1:1', value: 1 }, { label: '4:3', value: 4 / 3 }, { label: '3:2', value: 3 / 2 }, { label: '16:9', value: 16 / 9 }, { label: '9:16', value: 9 / 16 }] as const
type Mode = 'preview' | 'crop' | 'focal'

export function MediaEditor({ model, document, metadata, client, initialUsage, onUsageSave, onClose, onSaved }: MediaEditorProps) {
  const { t, i18n } = useTranslation('dashboard')
  const prompt = useDashboardPrompt()
  const playerLabels = {
    playPause: t('media.player.playPause'), play: t('media.player.play'), pause: t('media.player.pause'), seek: t('media.player.seek'),
    muteUnmute: t('media.player.muteUnmute'), mute: t('media.player.mute'), unmute: t('media.player.unmute'), volume: t('media.player.volume'),
    playbackSpeed: t('media.player.playbackSpeed'), fullscreen: t('media.player.fullscreen'),
    enterFullscreen: t('media.player.enterFullscreen'), exitFullscreen: t('media.player.exitFullscreen'),
  }
  const descriptionId = useId()
  const [opener] = useState(() => globalThis.document?.activeElement)
  const [framing, setFraming] = useState<MediaFraming>(() => readFraming(initialUsage ? initialUsage.framing : document.framing))
  const [mode, setMode] = useState<Mode>('crop')
  const [zoom, setZoom] = useState(1)
  const target = posterTarget(model.fields)
  const [poster, setPoster] = useState(initialUsage?.poster?.assetId ?? (typeof document.poster === 'string' ? document.poster : ''))
  const [posterModel, setPosterModel] = useState(initialUsage?.poster?.model ?? target ?? model.id)
  const [pickingPoster, setPickingPoster] = useState(false)
  const [posterFrame, setPosterFrame] = useState<MediaFraming>(() => readFraming(initialUsage ? initialUsage.poster?.framing : document.posterFraming))
  const [alt, setAlt] = useState(initialUsage?.alt ?? (typeof document.alt === 'string' ? document.alt : ''))
  const [caption, setCaption] = useState(initialUsage?.caption ?? '')
  const initial = useRef({ framing, poster, posterModel, posterFrame, alt, caption })
  const initialAudio = useRef({ trim: { start: 0, end: 0 }, gain: 1 })
  const confirmingClose = useRef(false)
  const processingAbort = useRef<AbortController | undefined>(undefined)
  const [processingProgress, setProcessingProgress] = useState(0)
  const [operation, setOperation] = useState<'save' | 'export' | 'rendition' | 'server-rendition' | 'video-rendition' | 'server-video-rendition' | 'poster-upload' | 'capture-frame' | 'poster-edit'>()
  const busy = operation !== undefined
  const [error, setError] = useState<unknown>()
  const retainError = (reason: unknown, fallback: StandaloneMessageKey) =>
    reason instanceof DashboardRequestError || isDashboardMessage(reason) ? reason : message(fallback)
  const fileRef = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [trim, setTrim] = useState({ start: 0, end: 0 })
  const [gain, setGain] = useState(1)
  const [ambient, setAmbient] = useState(false)
  const [timelineFrames, setTimelineFrames] = useState<readonly { time: number; url: string }[]>([])
  const [waveform, setWaveform] = useState<readonly number[]>([])
  const [posterEditor, setPosterEditor] = useState<{ document: DashboardDocument; metadata: DashboardMediaMetadata }>()
  const drag = useRef<{ pointerId: number; x: number; y: number; crop: MediaCrop; corner?: 'nw' | 'ne' | 'sw' | 'se' } | undefined>(undefined)
  const [source, setSource] = useState<{ width: number; height: number }>()
  const width = source?.width ?? metadata.width ?? 1600
  const height = source?.height ?? metadata.height ?? 900
  const crop = framing.crop ?? resolveMediaCrop(width, height, framing)
  const geometry = mediaGeometry(width, height, framing)
  const ratio = geometry.aspectRatio
  const focalBounds = framing.crop ?? { x: 0, y: 0, width: 1, height: 1 }
  const focal = framing.focalPoint ?? center(crop)
  const isVideo = metadata.kind === 'video'
  const isAudio = metadata.kind === 'audio'
  const kindLabel = t(`media.kindNames.${metadata.kind === 'image' ? 'image' : metadata.kind === 'video' ? 'video' : metadata.kind === 'audio' ? 'audio' : 'file'}`)
  const posterCollections = useBootstrap()
  const imageCollections = posterCollections.data?.models.filter(candidate => posterCollections.data?.mutationsAllowed === true &&
    dashboardActions(candidate).create && (initialUsage || candidate.id === target) &&
    candidate.upload?.mimeTypes.some(mime => mime === '*/*' || mime.startsWith('image/'))) ?? []
  const [uploadModel, setUploadModel] = useState('')
  const [storageChoice, setStorageChoice] = useState('')
  const upload = resolveUploadTarget(imageCollections, uploadModel, storageChoice)
  const destination = upload.enabled ? upload.model?.id : undefined
  const mediaURL = client.assetDeliveryURL(model.id, document.id)

  useEffect(() => {
    setTimelineFrames([]); setWaveform([])
    if ((!isVideo && !isAudio) || duration <= 0) return
    const controller = new AbortController()
    let objectURLs: string[] = []
    void import('@aonida/modules/browser').then(async media => {
      if (isVideo) {
        const frames = await media.extractMediaFilmstrip(mediaURL, duration, 12, controller.signal)
        if (controller.signal.aborted) return
        objectURLs = frames.map(frame => URL.createObjectURL(frame.image))
        setTimelineFrames(frames.map((frame, index) => ({ time: frame.time, url: objectURLs[index]! })))
      } else {
        const samples = await media.extractMediaWaveform(mediaURL, duration, 144, controller.signal, metadata.size)
        setWaveform(samples)
      }
    }).catch(reason => { if (!controller.signal.aborted) console.warn('Media preview extraction failed.', reason) })
    return () => { controller.abort(); objectURLs.forEach(URL.revokeObjectURL) }
  }, [duration, isAudio, isVideo, mediaURL])

  const updateCrop = (next: MediaCrop) => setFraming(value => {
    const width = clamp(next.width, .01, 1)
    const height = clamp(next.height, .01, 1)
    const crop = { x: clamp(next.x, 0, 1 - width), y: clamp(next.y, 0, 1 - height), width, height }
    return normalizeMediaFraming({
      ...value, crop, aspectRatio: next.width === value.crop?.width && next.height === value.crop?.height ? value.aspectRatio ?? null : null,
      ...(value.focalPoint ? { focalPoint: {
        x: clamp(value.focalPoint.x, crop.x, crop.x + crop.width),
        y: clamp(value.focalPoint.y, crop.y, crop.y + crop.height),
      } } : {}),
    })
  })
  const applyRatio = (value: number) => {
    setFraming(current => {
      const focalPoint = current.focalPoint
      const next = { ...(focalPoint ? { focalPoint } : {}), ...(value === 0 ? {} : { aspectRatio: value === -1 ? null : value }) }
      return value === -1 ? { ...next, crop } : next
    })
  }
  const save = async () => {
    setOperation('save'); setError(undefined)
    try {
      const savedFraming = normalizeMediaFraming(framing)
      if (onUsageSave) {
        onUsageSave({
          model: model.id, assetId: document.id, framing: savedFraming, alt,
          ...(caption ? { caption } : {}),
          ...(isVideo && poster ? { poster: { model: posterModel, assetId: poster, framing: normalizeMediaFraming(posterFrame) } } : {}),
        })
        return
      }
      const fields = new Set(model.fields?.map(field => field.name))
      const saved = await client.updateDocument(model.id, document.id, {
        expectedUpdatedAt: document.updatedAt,
        data: {
          framing: savedFraming,
          ...(fields.has('alt') && alt !== (document.alt ?? '') ? { alt } : {}),
          ...(isVideo && fields.has('poster') ? { poster: poster || null } : {}),
          ...(isVideo && fields.has('posterFraming') ? { posterFraming: normalizeMediaFraming(posterFrame) } : {}),
        },
      })
      if (!saved.document) { setError(message('media.errors.saveAsset')); return }
      onSaved?.(saved.document)
    } catch (reason) { setError(retainError(reason, 'media.errors.saveSettings')) }
    finally { setOperation(undefined) }
  }
  const queryClient = useQueryClient()
  const uploadPoster = async (file?: File, trackOperation = true) => {
    if (!file || !destination) return
    if (trackOperation) setOperation('poster-upload')
    setError(undefined)
    try {
      const result = await client.uploadAsset(destination, file, 'image', undefined,
        upload.destination ? { destination: upload.destination } : {})
      if (!result.document) { setError(message('media.errors.posterUploadMissing')); return }
      void queryClient.invalidateQueries({ queryKey: mediaQueryKey })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', destination] })
      setPoster(result.document.id)
      setPosterModel(destination)
      setPosterFrame({})
    } catch (reason) { setError(retainError(reason, 'media.errors.posterUploadFailed')) }
    finally { if (trackOperation) setOperation(undefined); if (fileRef.current) fileRef.current.value = '' }
  }
  const captureFrame = async () => {
    const video = videoRef.current
    if (!video || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) { setError(message('media.errors.frameUnavailable')); return }
    setOperation('capture-frame'); setError(undefined)
    try {
      if (video.videoWidth * video.videoHeight > 16_777_216) { setError(message('media.errors.frameTooLarge')); return }
      let blob: Blob
      try {
        blob = await extractMediaFrame(mediaURL, video.currentTime)
      } catch {
        // Keep the existing browser-native path for codecs unsupported by the WebCodecs runtime.
        try {
          const canvas = window.document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight
          const context = canvas.getContext('2d'); if (!context) throw new DashboardMessageError('media.errors.captureFrame')
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
          blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new DashboardMessageError('media.errors.encodeFrame')), 'image/png'))
        } catch {
          throw new DashboardMessageError('media.errors.frameExtraction')
        }
      }
      if (blob.size > 20 * 1024 * 1024) throw new DashboardMessageError('media.errors.posterTooLarge')
      const file = new File([blob], `${metadata.filename.replace(/\.[^.]+$/, '')}-poster.png`, { type: 'image/png' })
      await uploadPoster(file, false)
    } catch (error) { setError(error instanceof DashboardMessageError ? error : message('media.errors.frameCapture')) }
    finally { setOperation(undefined) }
  }
  const editPoster = async () => {
    if (!poster) return
    setOperation('poster-edit')
    setError(undefined)
    try {
      const metadata = await client.getAssetMetadata(posterModel, poster)
      const result = await client.getDocument(posterModel, poster)
      if (!result.document || metadata.kind !== 'image') { setError(message('media.errors.posterUnavailable')); return }
      setPosterEditor({ document: result.document, metadata })
    } catch (reason) { setError(retainError(reason, 'media.errors.posterMetadata')) }
    finally { setOperation(undefined) }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (mode === 'focal' && event.buttons === 1 && surface.current) {
      const bounds = surface.current.getBoundingClientRect()
      const x = clamp((event.clientX - bounds.left) / bounds.width, focalBounds.x, focalBounds.x + focalBounds.width)
      const y = clamp((event.clientY - bounds.top) / bounds.height, focalBounds.y, focalBounds.y + focalBounds.height)
      setFraming(current => ({ ...current, focalPoint: { x, y } }))
      return
    }
    const start = drag.current
    if (!start || start.pointerId !== event.pointerId || !surface.current) return
    const bounds = surface.current.getBoundingClientRect()
    const dx = (event.clientX - start.x) / bounds.width, dy = (event.clientY - start.y) / bounds.height
    const next = start.corner
      ? resizeCrop(start.crop, start.corner, dx, dy)
      : { ...start.crop, x: start.crop.x + dx, y: start.crop.y + dy }
    updateCrop(next)
  }
  const beginCropMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!surface.current) return
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, crop }
    event.currentTarget.setPointerCapture(event.pointerId)
    surface.current.setAttribute('data-drag-cursor', 'grabbing')
  }
  const beginCropResize = (event: PointerEvent<HTMLElement>, corner: 'nw' | 'ne' | 'sw' | 'se') => {
    event.preventDefault(); event.stopPropagation()
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, crop, corner }
    event.currentTarget.setPointerCapture(event.pointerId)
    surface.current?.setAttribute('data-drag-cursor', corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize')
  }
  const focalPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (mode !== 'focal' || !surface.current) return
    const bounds = surface.current.getBoundingClientRect()
    const x = clamp((event.clientX - bounds.left) / bounds.width, focalBounds.x, focalBounds.x + focalBounds.width)
    const y = clamp((event.clientY - bounds.top) / bounds.height, focalBounds.y, focalBounds.y + focalBounds.height)
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.setAttribute('data-drag-cursor', 'grabbing')
    setFraming(current => ({ ...current, focalPoint: { x, y } }))
  }
  const mediaStyle = geometry.imageStyle
  const exportCroppedImage = async () => {
    if (isVideo || metadata.size > 25 * 1024 * 1024) return
    setOperation('export'); setError(undefined)
    try {
      const response = await fetch(mediaURL, { credentials: 'same-origin' })
      if (!response.ok) { setError(message('media.errors.originalDownload', { status: response.status })); return }
      const input = await response.blob()
      const { exportFramedImage } = await import('@aonida/modules/media/image-processing')
      const output = await exportFramedImage(input, normalizeMediaFraming(framing), metadata.contentType === 'image/png' ? 'image/png' : 'image/jpeg')
      const objectURL = URL.createObjectURL(output)
      const anchor = window.document.createElement('a')
      anchor.href = objectURL
      anchor.download = `${metadata.filename.replace(/\.[^.]+$/, '')}-cropped.${output.type === 'image/png' ? 'png' : 'jpg'}`
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(objectURL), 1000)
    } catch (error) { setError(error instanceof OperationError ? error : message('media.errors.cropExport')) }
    finally { setOperation(undefined) }
  }
  const saveImageRendition = async (processing: 'browser' | 'server' = 'browser') => {
    if (isVideo || metadata.kind !== 'image' || metadata.size > 25 * 1024 * 1024) return
    setOperation(processing === 'server' ? 'server-rendition' : 'rendition'); setError(undefined)
    const controller = new AbortController(); processingAbort.current = controller; setProcessingProgress(0)
    try {
      const format = (['image/jpeg', 'image/png', 'image/webp'] as const).find(candidate => candidate === metadata.contentType) ?? 'image/png'
      const recipe = { kind: 'image' as const, crop, output: { format, ...(format === 'image/png' ? {} : { quality: .9 }) } }
      const filename = `${metadata.filename.replace(/\.[^.]+$/, '')}-edited.${format === 'image/jpeg' ? 'jpg' : format.slice(6)}`
      let rendition
      if (processing === 'server') rendition = await client.createServerMediaRendition(model.id, document.id, recipe, filename, controller.signal)
      else {
        const response = await fetch(mediaURL, { credentials: 'same-origin', signal: controller.signal })
        if (!response.ok) throw message('media.errors.originalDownload', { status: response.status })
        const input = await response.blob()
        const { processImageInBrowser } = await import('@aonida/modules/media/image-processing')
        const output = await processImageInBrowser(input, recipe, { signal: controller.signal, onProgress: setProcessingProgress })
        rendition = await client.createMediaRendition(model.id, document.id, recipe, output, filename, controller.signal)
      }
      await queryClient.invalidateQueries({ queryKey: mediaQueryKey })
      queryClient.setQueryData<readonly import('@aonida/modules/media').MediaRendition[]>(['dashboard', 'media-renditions', model.id, document.id], current =>
        [...(current ?? []).filter(entry => entry.renditionId !== rendition.renditionId), rendition])
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof DashboardRequestError || isDashboardMessage(reason) ? reason : message('media.errors.cropExport')) }
    finally { if (processingAbort.current === controller) processingAbort.current = undefined; setOperation(undefined) }
  }
  const saveVideoRendition = async (processing: 'browser' | 'server' = 'browser') => {
    if (!isVideo || metadata.size > 100 * 1024 * 1024 || trim.end <= trim.start) return
    setOperation(processing === 'server' ? 'server-video-rendition' : 'video-rendition'); setError(undefined)
    const controller = new AbortController(); processingAbort.current = controller; setProcessingProgress(0)
    try {
      const recipe = { kind: 'video' as const, trim, crop, output: { format: 'video/webm' as const, quality: .8 } }
      const filename = `${metadata.filename.replace(/\.[^.]+$/, '')}-edited.webm`
      let rendition
      if (processing === 'server') rendition = await client.createServerMediaRendition(model.id, document.id, recipe, filename, controller.signal)
      else {
        const response = await fetch(mediaURL, { credentials: 'same-origin', signal: controller.signal })
        if (!response.ok) throw message('media.errors.originalDownload', { status: response.status })
        const input = await response.blob()
        const { processVideoInBrowser } = await import('@aonida/modules/browser')
        const output = await processVideoInBrowser(input, recipe, { signal: controller.signal, onProgress: setProcessingProgress })
        rendition = await client.createMediaRendition(model.id, document.id, recipe, output, filename, controller.signal)
      }
      await queryClient.invalidateQueries({ queryKey: mediaQueryKey })
      queryClient.setQueryData<readonly import('@aonida/modules/media').MediaRendition[]>(['dashboard', 'media-renditions', model.id, document.id], current =>
        [...(current ?? []).filter(entry => entry.renditionId !== rendition.renditionId), rendition])
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof DashboardRequestError || isDashboardMessage(reason) ? reason : message('media.errors.videoExportFailed')) }
    finally { if (processingAbort.current === controller) processingAbort.current = undefined; setOperation(undefined) }
  }
  const saveAudioRendition = async (processing: 'browser' | 'server' = 'browser') => {
    if (!isAudio || metadata.size > 100 * 1024 * 1024 || trim.end <= trim.start) return
    setOperation(processing === 'server' ? 'server-rendition' : 'rendition'); setError(undefined)
    const controller = new AbortController(); processingAbort.current = controller; setProcessingProgress(0)
    try {
      const recipe = { kind: 'audio' as const, trim, ...(gain !== 1 ? { gain } : {}), output: { format: 'audio/wav' as const, quality: .8 } }
      const filename = `${metadata.filename.replace(/\.[^.]+$/, '')}-edited.wav`
      let rendition
      if (processing === 'server') rendition = await client.createServerMediaRendition(model.id, document.id, recipe, filename, controller.signal)
      else {
        const response = await fetch(mediaURL, { credentials: 'same-origin', signal: controller.signal })
        if (!response.ok) throw message('media.errors.originalDownload', { status: response.status })
        const input = await response.blob()
        const { processAudioInBrowser } = await import('@aonida/modules/browser')
        const output = await processAudioInBrowser(input, recipe, { signal: controller.signal, onProgress: setProcessingProgress })
        rendition = await client.createMediaRendition(model.id, document.id, recipe, output, filename, controller.signal)
      }
      await queryClient.invalidateQueries({ queryKey: mediaQueryKey })
      queryClient.setQueryData<readonly import('@aonida/modules/media').MediaRendition[]>(['dashboard', 'media-renditions', model.id, document.id], current =>
        [...(current ?? []).filter(entry => entry.renditionId !== rendition.renditionId), rendition])
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof DashboardRequestError || isDashboardMessage(reason) ? reason : message('media.errors.audioExportFailed')) }
    finally { if (processingAbort.current === controller) processingAbort.current = undefined; setOperation(undefined) }
  }

  const metadataDirty = !equalContent(initial.current, { framing, poster, posterModel, posterFrame, alt, caption })
  const dirty = metadataDirty ||
    (isVideo || isAudio) && !equalContent(initialAudio.current, { trim, gain })
  const mayDismiss = async () => {
    if (busy || confirmingClose.current || pickingPoster || posterEditor) return false
    if (!dirty) return true
    confirmingClose.current = true
    try {
      return await prompt(t => ({ title: t('editor.document.discardValuesTitle'), description: t('media.discardEditsDescription'),
        confirmText: t('common.actions.discard'), confirmIcon: icons.action.discard, cancelText: t('editor.document.keepEditing'), variant: 'danger' }))
    } finally { confirmingClose.current = false }
  }
  useBlocker({
    shouldBlockFn: async () => !await mayDismiss(),
    enableBeforeUnload: () => dirty || busy,
  })

  return <FocusModal open onOpenChange={async open => { if (!open && await mayDismiss()) onClose() }}>
    <FocusModal.Content aria-describedby={descriptionId}
      onCloseAutoFocus={event => {
        if (opener instanceof HTMLElement && opener.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }) }
      }}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('media.edit', { kind: kindLabel })}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body scrollArea={false} className="grid min-h-0 flex-1 grid-rows-[minmax(240px,45dvh)_auto] overflow-auto overscroll-contain md:grid-cols-[minmax(0,1fr)_minmax(260px,340px)] md:grid-rows-[minmax(0,1fr)]">
        <FocusModal.Description id={descriptionId} className="sr-only">{t('media.framingDescription')}</FocusModal.Description>
        <section className="flex min-h-0 min-w-0 flex-col p-3 md:px-6 md:pt-4 md:pb-6" aria-label={t('media.framingWorkspace', { kind: kindLabel })}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 [&>div]:flex [&>div]:flex-wrap [&>div]:items-center [&>div]:gap-2"><div role="group" aria-label={t('media.editingMode')}>{(['preview', 'crop', 'focal'] as const).map(item => <Button key={item} type="button" size="sm" variant={mode === item ? "secondary" : "ghost"} aria-pressed={mode === item} onClick={() => setMode(item)}>{t(`media.modes.${item}`)}</Button>)}{isVideo && <Button type="button" size="sm" variant={ambient ? 'secondary' : "ghost"} aria-pressed={ambient} onClick={() => setAmbient(value => !value)}>{t('media.ambientMode')}</Button>}</div><div><Button type="button" variant="secondary" size="sm" aria-label={t('media.zoomOut')} onClick={() => setZoom(value => Math.max(.5, value - .25))}><Icon icon={icons.editor.divider} /></Button><span>{new Intl.NumberFormat(i18n.language, { style: 'percent' }).format(zoom)}</span><Button type="button" variant="secondary" size="sm" aria-label={t('media.zoomIn')} onClick={() => setZoom(value => Math.min(2, value + .25))}><Icon icon={icons.action.create} /></Button><Button type="button" variant="ghost" size="sm" onClick={() => setZoom(1)}><Icon icon={icons.control.expand} />{t('media.fit')}</Button></div></div>
          <div className="grid min-h-0 flex-1 place-items-center-safe overflow-auto rounded-md bg-ui-bg-subtle [container-type:size]"><div className="relative" style={{ aspectRatio: mode === 'preview' ? ratio : width / height,
            width: `calc(min(94cqw, ${(mode === 'preview' ? ratio : width / height) * 94}cqh, 1100px) * ${zoom})`,
          }}>
            <div className={`absolute inset-0 touch-none overflow-hidden select-none ${mode === 'focal' ? 'cursor-crosshair' : ''}`}
              ref={surface} onPointerDown={focalPointer} onPointerMove={onPointerMove} onLostPointerCapture={event => {
                drag.current = undefined
                event.currentTarget.removeAttribute('data-drag-cursor')
              }}>
              {isVideo ? <MediaPlayer labels={playerLabels} ambient={ambient && mode === 'preview'} className="absolute! inset-0 h-full w-full overflow-hidden" controls={mode === 'preview'} media={<video ref={videoRef} className="absolute inset-0 h-full w-full max-w-none object-cover" src={mediaURL} preload="metadata" playsInline poster={poster ? client.assetDeliveryURL(posterModel, poster) : undefined} onLoadedMetadata={event => {
                const { videoWidth, videoHeight, duration } = event.currentTarget
                if (videoWidth && videoHeight) setSource({ width: videoWidth, height: videoHeight })
                setDuration(Number.isFinite(duration) ? duration : 0)
                const nextTrim = { start: 0, end: Number.isFinite(duration) ? duration : 0 }
                setTrim(nextTrim); initialAudio.current = { ...initialAudio.current, trim: nextTrim }
              }} onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)} onSeeked={event => setCurrentTime(event.currentTarget.currentTime)} onError={() => setError(message('media.errors.videoDecode'))} style={{ objectPosition: geometry.objectPosition }} />} /> : isAudio ? <MediaPlayer labels={playerLabels} className="absolute! inset-0 grid place-items-center p-4" media={<audio ref={audioRef} className="w-full" src={mediaURL} preload="metadata" onLoadedMetadata={event => {
                const { duration } = event.currentTarget
                setDuration(Number.isFinite(duration) ? duration : 0)
                const nextTrim = { start: 0, end: Number.isFinite(duration) ? duration : 0 }
                setTrim(nextTrim); initialAudio.current = { ...initialAudio.current, trim: nextTrim }
              }} onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)} onSeeked={event => setCurrentTime(event.currentTarget.currentTime)} onError={() => setError(message('media.errors.audioDecode'))} />} /> : <img className="absolute inset-0 h-full w-full max-w-none object-fill" src={mediaURL} alt={alt || metadata.filename} draggable={false} onLoad={event => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (naturalWidth && naturalHeight) setSource({ width: naturalWidth, height: naturalHeight })
              }} style={mode === 'preview' ? mediaStyle : undefined} />}
              {mode === 'crop' && <>
                <div className="pointer-events-none absolute inset-0 bg-ui-contrast-fg-primary/50" style={{ clipPath: cropShade(crop) }} />
                <div className="absolute touch-none border-2 border-ui-contrast-fg-primary shadow-xs" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }}>
                  <button type="button" className="absolute inset-0 cursor-grab active:cursor-grabbing" aria-label={t('media.moveCrop')}
                    onPointerDown={beginCropMove} onKeyDown={event => {
                      const shift = arrowOffset(event.key, event.shiftKey)
                      if (!shift) return
                      event.preventDefault()
                      updateCrop({ ...crop, x: crop.x + shift.x, y: crop.y + shift.y })
                    }} />
                  {cropHandles.map(({ corner }) => <button key={corner} type="button"
                    className="absolute size-3 rounded-xs bg-ui-contrast-fg-primary shadow-xs data-[corner=nw]:-start-1 data-[corner=nw]:-top-1 data-[corner=ne]:-end-1 data-[corner=ne]:-top-1 data-[corner=sw]:-start-1 data-[corner=sw]:-bottom-1 data-[corner=se]:-end-1 data-[corner=se]:-bottom-1 data-[diagonal=true]:cursor-nwse-resize data-[diagonal=false]:cursor-nesw-resize" data-corner={corner} data-diagonal={corner === 'nw' || corner === 'se'} aria-label={t(`media.cropHandles.${corner}`)}
                    onPointerDown={event => beginCropResize(event, corner)}
                    onKeyDown={event => {
                      const shift = arrowOffset(event.key, event.shiftKey)
                      if (!shift) return
                      event.preventDefault()
                      updateCrop(resizeCrop(crop, corner, shift.x, shift.y))
                    }} />)}
                </div>
              </>}
              {mode === 'focal' && <button type="button" className="absolute z-1 grid size-6 -translate-1/2 cursor-grab place-items-center rounded-full border-2 border-ui-fg-on-color bg-ui-bg-interactive text-ui-fg-on-color shadow-xs" aria-label={t('media.moveFocal')} style={{ left: `${focal.x * 100}%`, top: `${focal.y * 100}%` }} onKeyDown={event => { const step = event.shiftKey ? .05 : .01; const shifts: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }; const shift = shifts[event.key]; if (!shift) return; event.preventDefault(); const point = focal; setFraming(current => ({ ...current, focalPoint: { x: clamp(point.x + shift[0], focalBounds.x, focalBounds.x + focalBounds.width), y: clamp(point.y + shift[1], focalBounds.y, focalBounds.y + focalBounds.height) } })) }}><span aria-hidden="true">+</span></button>}
            </div>
          </div></div>
        </section>
        <aside className="flex min-h-0 min-w-0 flex-col gap-6 border-t border-ui-border-base p-4 md:overflow-y-auto md:overscroll-contain md:border-s md:border-t-0 [&>section]:flex [&>section]:flex-col [&>section]:gap-3 [&_figure]:max-w-36">
          {(isVideo || isAudio) && <section><h3>{t('media.timeline.title')}</h3><MediaTimeline kind={isVideo ? 'video' : 'audio'} duration={duration} currentTime={currentTime} onSeek={seconds => { if (isVideo && videoRef.current) videoRef.current.currentTime = seconds; if (isAudio && audioRef.current) audioRef.current.currentTime = seconds }} {...(trim.end > trim.start ? { trim } : {})} onTrimChange={setTrim} frames={timelineFrames} samples={waveform} labels={{ seek: t('media.timeline.seek'), trimStart: t('media.timeline.trimStart'), trimEnd: t('media.timeline.trimEnd') }} />{isVideo && <><Button type="button" variant="secondary" size="sm" loading={operation === 'video-rendition'} disabled={busy || metadata.size > 100 * 1024 * 1024 || trim.end <= trim.start} onClick={() => void saveVideoRendition()}><Icon icon={icons.action.save} />{t('media.saveVideoRendition')}</Button>{posterCollections.data?.serverMediaProcessing && <Button type="button" variant="ghost" size="sm" loading={operation === 'server-video-rendition'} disabled={busy || metadata.size > 100 * 1024 * 1024 || trim.end <= trim.start} onClick={() => void saveVideoRendition('server')}>{t('media.saveOnServer')}</Button>}</>}{isAudio && <><label className="flex items-center justify-between gap-3 text-sm text-ui-fg-subtle">{t('media.audioGain')}<input aria-label={t('media.audioGain')} className="max-w-40 flex-1" type="range" min="0" max="4" step="0.05" value={gain} onChange={event => setGain(Number(event.target.value))} /></label><Button type="button" variant="secondary" size="sm" loading={operation === 'rendition'} disabled={busy || metadata.size > 100 * 1024 * 1024 || trim.end <= trim.start} onClick={() => void saveAudioRendition()}><Icon icon={icons.action.save} />{t('media.saveAudioRendition')}</Button>{posterCollections.data?.serverMediaProcessing && <Button type="button" variant="ghost" size="sm" loading={operation === 'server-rendition'} disabled={busy || metadata.size > 100 * 1024 * 1024 || trim.end <= trim.start} onClick={() => void saveAudioRendition('server')}>{t('media.saveOnServer')}</Button>}</>}</section>}
          {!isAudio && <section><h3>{t('media.framing')}</h3><span className="grid gap-1.5 text-sm text-ui-fg-subtle">{t('media.aspectRatio')}</span><div className="flex flex-wrap gap-1.5">{ratios.map(item => {
              const selected = item.value === 0 ? framing.aspectRatio === undefined && !framing.crop
                : item.value === -1 ? framing.aspectRatio === null : Math.abs((framing.aspectRatio ?? 0) - item.value) < .001
              return <Button type="button" size="sm" variant={selected ? 'secondary' : "ghost"} key={item.value} aria-pressed={selected} onClick={() => applyRatio(item.value)}>{'key' in item ? t(`media.ratios.${item.key}`) : item.label}</Button>
            })}</div>
            <div className="grid grid-cols-2 gap-2 [&>label]:flex [&>label]:items-center [&>label]:justify-between [&>label]:gap-2 [&>label]:text-sm [&>label]:text-ui-fg-subtle [&_input]:max-w-20">{(['x', 'y', 'width', 'height'] as const).map(key => <label key={key}>{key === 'x' || key === 'y' ? key.toUpperCase() : t(key === 'width' ? 'media.cropSize.width' : 'media.cropSize.height')}<Input type="number" min="0" max="100" step="1" value={Math.round(crop[key] * 100)} onChange={event => { const value = Number(event.target.value); if (!Number.isFinite(value)) return; const unit = clamp(value / 100); const next = { ...crop, [key]: unit }; if (key === 'x') next.width = Math.min(next.width, 1 - unit); if (key === 'y') next.height = Math.min(next.height, 1 - unit); if (key === 'width') next.x = Math.min(next.x, 1 - unit); if (key === 'height') next.y = Math.min(next.y, 1 - unit); updateCrop(next) }} /></label>)}</div>
            <div className="grid grid-cols-2 gap-2 [&>label]:flex [&>label]:items-center [&>label]:justify-between [&>label]:gap-2 [&>label]:text-sm [&>label]:text-ui-fg-subtle [&_input]:max-w-20">{(['x', 'y'] as const).map(axis => <label key={axis}>{t('media.focalAxis', { axis: axis.toUpperCase() })}<Input aria-label={t('media.focalPercent', { axis: axis.toUpperCase() })} type="number" min="0" max="100" value={Math.round(focal[axis] * 100)} onChange={event => { const unit = clamp(Number(event.target.value) / 100); const point = focal; setFraming(current => ({ ...current, focalPoint: { ...point, [axis]: clamp(unit, focalBounds[axis], focalBounds[axis] + focalBounds[axis === 'x' ? 'width' : 'height']) } })) }} /></label>)}</div>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setFraming({}); setZoom(1) }}><Icon icon={icons.action.restore} />{t('media.resetFraming')}</Button>
            {!isVideo && !isAudio && <><Button type="button" variant="secondary" size="sm" loading={operation === 'rendition'} disabled={busy || metadata.size > 25 * 1024 * 1024} onClick={() => void saveImageRendition()}><Icon icon={icons.action.save} />{t('media.saveRendition')}</Button>{posterCollections.data?.serverMediaProcessing && <Button type="button" variant="ghost" size="sm" loading={operation === 'server-rendition'} disabled={busy || metadata.size > 25 * 1024 * 1024} onClick={() => void saveImageRendition('server')}>{t('media.saveOnServer')}</Button>}<Button type="button" variant="ghost" size="sm" loading={operation === 'export'} disabled={busy || metadata.size > 25 * 1024 * 1024} onClick={() => void exportCroppedImage()}><Icon icon={icons.action.download} />{t('media.downloadCrop')}</Button></>}
          </section>}
          {isVideo && (initialUsage || target) && <section>
            <h3>{t('media.poster')}</h3>
            {poster ? <AssetUsagePreview usage={{ model: posterModel, assetId: poster, framing: posterFrame }} client={client} /> : <p>{t('media.noPoster')}</p>}
            <input ref={fileRef} hidden type="file" accept="image/*" onChange={event => void uploadPoster(event.currentTarget.files?.[0])} />
            {imageCollections.length > 1 && <div className="grid gap-1.5">
              <Text size="small" className="text-ui-fg-subtle">{t('media.posterDestination')}</Text>
              <Select value={uploadModel} onValueChange={value => { setStorageChoice(''); setUploadModel(value) }} size="small" disabled={busy}>
                <Select.Trigger aria-label={t('media.posterDestination')}><Select.Value placeholder={t('media.chooseCollection')} /></Select.Trigger>
                <Select.Content>{imageCollections.map(collection => <Select.Item key={collection.id} value={collection.id}>{collection.label}</Select.Item>)}</Select.Content>
              </Select>
            </div>}
            <UploadDestination target={upload} busy={busy} onChange={setStorageChoice} />
            <div className="flex flex-wrap gap-1">
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setPickingPoster(true)}><Icon icon={icons.navigation.media} />{t('media.chooseImage')}</Button>
              <Button type="button" variant="secondary" size="sm" loading={operation === 'poster-upload'} disabled={busy || !destination} onClick={() => fileRef.current?.click()}>{poster ? <Icon icon={icons.action.replace} /> : <Icon icon={icons.action.upload} />}{poster ? t('media.uploadReplacement') : t('media.uploadPoster')}</Button>
              <Button type="button" variant="ghost" size="sm" loading={operation === 'capture-frame'} disabled={busy || !destination} onClick={() => void captureFrame()}><Icon icon={icons.action.capture} />{t('media.captureFrame')}</Button>
              {poster && <>
                <Button type="button" variant="ghost" size="sm" loading={operation === 'poster-edit'} disabled={busy} onClick={() => void editPoster()}><Icon icon={icons.action.edit} />{t('media.editPosterFraming')}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setPoster(''); setPosterFrame({}) }}><Icon icon={icons.action.remove} />{t('media.removePoster')}</Button>
              </>}
            </div>
            <small>{t('media.cancelledAssetsRemain')}</small>
          </section>}
          <section><h3>{t('media.metadata')}</h3><div className="text-sm text-ui-fg-subtle">{metadata.contentType} · {formatFileSize(metadata.size, i18n.language)}</div>{metadata.width && metadata.height && <div className="text-sm text-ui-fg-subtle">{t('media.pixelDimensions', { width: metadata.width, height: metadata.height })}</div>}{isVideo && <div className="text-sm text-ui-fg-subtle">{metadata.duration !== undefined ? t('media.durationWithValue', { duration: formatDuration(metadata.duration, i18n.language) }) : t('media.durationBrowser', { duration: formatDuration(duration, i18n.language) })}{metadata.videoCodec ? ` · ${metadata.videoCodec}` : ''}{metadata.rotation ? ` · ${t('media.rotationDegrees', { degrees: metadata.rotation })}` : ''}</div>}<label className="grid gap-1.5 text-sm text-ui-fg-subtle">{t('media.alternativeText')}<Input maxLength={2000} value={alt} onChange={event => setAlt(event.target.value)} /></label>{initialUsage && <label>{t('media.caption')}<Input maxLength={2000} value={caption} onChange={event => setCaption(event.target.value)} /></label>}</section>
          {error !== undefined && <Text role="alert" size="small" className="text-ui-fg-error">{messageText(t, error)}</Text>}
        </aside>
      </FocusModal.Body>
      <FocusModal.Footer>
        {processingAbort.current && <div className="flex min-w-0 flex-1 items-center gap-2"><progress aria-label={t('media.processing')} className="h-1.5 min-w-12 flex-1" max={1} {...(operation?.startsWith('server-') ? {} : { value: processingProgress })} /><Button type="button" variant="ghost" size="sm" onClick={() => processingAbort.current?.abort()}>{t('media.cancelProcessing')}</Button></div>}
        <FocusModal.Close asChild><Button type="button" variant="secondary" size="sm" disabled={busy}><Icon icon={icons.control.close} />{t('media.cancel')}</Button></FocusModal.Close>
        <Button type="button" size="sm" loading={operation === 'save'} disabled={busy || !metadataDirty} onClick={() => void save()}><Icon icon={icons.action.save} />{t('common.actions.saveChanges')}</Button>
      </FocusModal.Footer>
    </FocusModal.Content>
    {pickingPoster && <ChooseAssetModal client={client} model={initialUsage ? undefined : target} kind="image" initialSelection={poster ? [{ model: posterModel, id: poster }] : undefined} onClose={() => setPickingPoster(false)} onSelect={choice => {
      if (posterModel !== choice.model || poster !== choice.document.id) {
        setPoster(choice.document.id)
        setPosterModel(choice.model)
        setPosterFrame(readFraming(choice.document.framing))
      }
      setPickingPoster(false)
    }} />}
    {posterEditor && <MediaEditor model={{ id: posterModel }} document={posterEditor.document}
      metadata={posterEditor.metadata} client={client} initialUsage={{ model: posterModel, assetId: poster, framing: posterFrame }}
      onUsageSave={next => { setPosterFrame(next.framing ?? {}); setPosterEditor(undefined) }}
      onClose={() => setPosterEditor(undefined)} />}
  </FocusModal>
}

function readFraming(value: unknown): MediaFraming { try { return value && typeof value === 'object' ? normalizeMediaFraming(value) : {} } catch { return {} } }
function center(crop: MediaCrop): { x: number; y: number } { return { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 } }
function clamp(value: number, min = 0, max = 1): number { return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min)) }

type CropCorner = 'nw' | 'ne' | 'sw' | 'se'
const cropHandles: readonly { corner: CropCorner }[] = [
  { corner: 'nw' },
  { corner: 'ne' },
  { corner: 'sw' },
  { corner: 'se' },
]

function resizeCrop(crop: MediaCrop, corner: CropCorner, dx: number, dy: number): MediaCrop {
  const west = corner.includes('w')
  const north = corner.includes('n')
  const right = crop.x + crop.width
  const bottom = crop.y + crop.height
  const x = west ? clamp(crop.x + dx, 0, right - Math.min(.03, crop.width)) : crop.x
  const y = north ? clamp(crop.y + dy, 0, bottom - Math.min(.03, crop.height)) : crop.y
  const endX = west ? right : clamp(right + dx, x + Math.min(.03, crop.width), 1)
  const endY = north ? bottom : clamp(bottom + dy, y + Math.min(.03, crop.height), 1)
  return { x, y, width: endX - x, height: endY - y }
}

function arrowOffset(key: string, large: boolean): { x: number; y: number } | undefined {
  const step = large ? .05 : .01
  switch (key) {
    case 'ArrowLeft': return { x: -step, y: 0 }
    case 'ArrowRight': return { x: step, y: 0 }
    case 'ArrowUp': return { x: 0, y: -step }
    case 'ArrowDown': return { x: 0, y: step }
  }
}

function cropShade(crop: MediaCrop): string {
  const x = `${crop.x * 100}%`
  const y = `${crop.y * 100}%`
  const right = `${(crop.x + crop.width) * 100}%`
  const bottom = `${(crop.y + crop.height) * 100}%`
  return `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x} ${y}, ${x} ${bottom}, ${right} ${bottom}, ${right} ${y}, ${x} ${y})`
}
