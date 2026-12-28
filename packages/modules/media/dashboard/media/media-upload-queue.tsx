import { Icon, StatusBadge, Button, Input, Label, Select, Heading, Text, FocusModal } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import type { MediaIdentity, MediaKind, UploadTransfer } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import { isDashboardMessage, message, messageText } from 'aonida/dashboard/i18n/errors.js'
import { mediaQueryKey } from 'aonida/dashboard/api/media-state.js'
import { dashboardMediaId, dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'

export function MediaUploadAction({ client, models, enabled, label, variant, collection, kinds, droppedFiles: initialFiles,
  onAssetUploaded, onBusyChange, onOpenChange }: Omit<Parameters<typeof MediaUploadQueue>[0], 'onUploaded'> & {
  enabled: boolean
  label?: string
  variant?: 'secondary'
  onOpenChange?(open: boolean): void
}) {
  const { t } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(Boolean(initialFiles?.length))
  const [droppedFiles, setDroppedFiles] = useState(initialFiles)
  const [busy, setBusy] = useState(false)
  const uploading = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const available = enabled && models.length > 0
  useBlocker({ shouldBlockFn: () => uploading.current, enableBeforeUnload: () => uploading.current })

  function changeOpen(next: boolean) {
    if (!next && uploading.current) return
    setOpen(next)
    if (!next) setDroppedFiles(undefined)
    onOpenChange?.(next)
  }

  return <>
    {available && <Button ref={trigger} type="button" size="sm" variant={variant ?? "default"} aria-haspopup="dialog"
      onClick={() => changeOpen(true)}><Icon icon={icons.action.upload} />{label ?? t('media.uploadFiles')}</Button>}
    <FocusModal open={open && (available || busy)} onOpenChange={changeOpen}>
      <FocusModal.Content onCloseAutoFocus={event => {
        if (!trigger.current?.isConnected) return
        event.preventDefault()
        trigger.current.focus({ preventScroll: true })
      }}>
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t('media.uploadFiles')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body>
          <div className="mx-auto max-w-3xl p-4 sm:p-6">
            <FocusModal.Description className="sr-only">{t('media.dropFiles')}</FocusModal.Description>
            {open && <MediaUploadQueue client={client} models={models} collection={collection} kinds={kinds} droppedFiles={droppedFiles}
              onAssetUploaded={onAssetUploaded} onBusyChange={pending => {
                uploading.current = pending
                setBusy(pending)
                onBusyChange?.(pending)
              }} onUploaded={model => {
                void queryClient.invalidateQueries({ queryKey: mediaQueryKey })
                void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] })
              }} />}
          </div>
        </FocusModal.Body>
        <FocusModal.Footer><Button type="button" variant="secondary" disabled={busy}
          onClick={() => changeOpen(false)}>{t('common.actions.done')}</Button></FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>
  </>
}

const uploadColors = { waiting: 'grey', uploading: 'blue', complete: 'green', failed: 'red', stopped: 'grey', unknown: 'orange' } as const
type Status = keyof typeof uploadColors
interface Upload { destination?: string; id: string; file: File; model: string; status: Status; progress?: number; error?: unknown; transfer?: UploadTransfer }

export function MediaUploadQueue({ client, models, collection, kinds, droppedFiles, onUploaded, onAssetUploaded, onBusyChange }: {
  client: DashboardClient
  models: readonly DashboardModel[]
  collection?: string | undefined
  kinds?: readonly MediaKind[] | undefined
  droppedFiles?: readonly File[] | undefined
  onUploaded(model: string): void
  onAssetUploaded?: ((asset: MediaIdentity) => void) | undefined
  onBusyChange?: ((busy: boolean) => void) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const navigate = useNavigate({ from: dashboardRoutes.media })
  const toast = useDashboardToast()
  const id = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [target, setTarget] = useState('')
  const [choice, setChoice] = useState('')
  const [uploads, setUploads] = useState<Upload[]>([])
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [statusMessage, setStatusMessage] = useState<unknown>()
  const running = useRef(false)
  const activeUploads = useRef(new Map<string, AbortController>())
  const consumed = useRef<readonly File[] | undefined>(undefined)
  const stop = useRef(false)
  const model = models.find(item => item.id === (collection ?? target)) ?? (models.length === 1 ? models[0] : undefined)
  const destinations = model?.upload?.destinations
  const destination = destinations?.length === 1 ? destinations[0] : destinations?.includes(choice) ? choice : model?.upload?.defaultDestination
  const needsDestination = destinations !== undefined && !destination
  const complete = uploads.filter(item => item.status === 'complete').length

  async function run(items: Upload[]) {
    if (running.current || !items.length) return
    running.current = true
    stop.current = false
    setBusy(true)
    onBusyChange?.(true)
    const update = (id: string, status: Status, error?: unknown, progress?: number) =>
      setUploads(current => current.map(item => item.id === id ? { ...item, status, ...(progress === undefined ? {} : { progress }), ...(error === undefined ? { error: undefined } : { error }) } : item))
    let next = 0
    const accepted = new Set<string>()
    const assets: MediaIdentity[] = []
    async function worker() {
      while (!stop.current && next < items.length) {
        const position = next++
        const job = items[position]!
        update(job.id, 'uploading')
        const controller = new AbortController()
        activeUploads.current.set(job.id, controller)
        try {
          const result = await client.uploadAsset(job.model, job.file, undefined, kinds, {
            ...(job.destination && { destination: job.destination }),
            ...(job.transfer ? { transfer: job.transfer } : {}),
            onTransfer: transfer => setUploads(current => current.map(item => item.id === job.id ? { ...item, transfer } : item)),
            signal: controller.signal,
            onProgress: (loaded, total) => update(job.id, 'uploading', undefined, total > 0 ? Math.min(100, loaded / total * 100) : undefined),
          })
          if (!result.document) {
            update(job.id, 'unknown', message('media.uploadNotConfirmed'))
            continue
          }
          accepted.add(job.model)
          assets[position] = { model: job.model, id: result.document.id }
          update(job.id, 'complete')
        } catch (error) {
          if (controller.signal.aborted) {
            if (error instanceof DOMException && error.name === 'AbortError') {
              setUploads(current => current.map(item => {
                if (item.id !== job.id) return item
                const stopped: Upload = { ...item, status: 'stopped' }
                delete stopped.transfer
                return stopped
              }))
            } else update(job.id, 'unknown', message('media.uploadUnknown'))
            continue
          }
          const status = typeof error === 'object' && error && 'status' in error ? Number(error.status) : 0
          // A timeout can be reported after the file was accepted.
          const rejected = status >= 400 && status < 500 && status !== 408
          update(job.id, rejected ? 'failed' : 'unknown', rejected
            ? error instanceof DashboardRequestError || isDashboardMessage(error) ? error : message('errors.unexpected')
            : message('media.uploadUnknown'))
        } finally { activeUploads.current.delete(job.id) }
      }
    }
    try {
      await Promise.all([worker(), worker(), worker()])
      for (const item of items.slice(next)) update(item.id, 'stopped')
      assets.forEach(asset => onAssetUploaded?.(asset))
      for (const model of accepted) onUploaded(model)
      const uploaded = assets.filter((asset): asset is MediaIdentity => Boolean(asset))
      const latestAsset = uploaded.at(-1)
      if (latestAsset) {
        const identity = { model: latestAsset.model, id: latestAsset.id }
        toast.success(message('media.uploadSuccessToast', { count: uploaded.length, total: items.length }), {
          position: 'bottom-left',
          contextAction: {
            label: message('common.actions.viewAsset'),
            run: async () => {
              await navigate({ to: dashboardRoutes.mediaDetail, params: { id: dashboardMediaId(identity.model, identity.id) },
                search: { stage: 'draft' }, state: { mediaOrigin: true } })
            },
          },
        })
      }
    } finally { running.current = false; setBusy(false); setStopping(false); onBusyChange?.(false) }
  }
  function add(files: FileList | readonly File[]) {
    if (running.current || !files.length) return
    if (!model || needsDestination) { setStatusMessage(message('media.chooseDestination')); return }
    if (files.length > 100) { setStatusMessage(message('media.uploadLimit')); return }
    setStatusMessage(undefined)
    const batch = [...files].map((file): Upload => ({
      id: crypto.randomUUID(), file, model: model.id, status: 'waiting', ...(destination && { destination }),
    }))
    setUploads(batch)
    void run(batch)
  }
  useEffect(() => {
    if (!model || needsDestination || !droppedFiles || consumed.current === droppedFiles) return
    consumed.current = droppedFiles
    add(droppedFiles)
  }, [droppedFiles, model?.id, needsDestination, destination])
  const retryable = uploads.filter(item => item.status === 'failed' || item.status === 'stopped' || item.status === 'unknown' && item.transfer !== undefined)
  const accept = kinds?.length && !kinds.includes('file')
    ? kinds.map(kind => `${kind}/*`).join(',') : model?.upload?.mimeTypes.join(',')
  return <section className="rounded-lg border border-dashed border-ui-border-base px-3 py-2.5" aria-label={t('media.uploadFiles')}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      add(event.dataTransfer.files)
    }}>
    <div className="flex flex-wrap items-center gap-2">
      {!collection && models.length > 1 && <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Label htmlFor={id}>{t('media.chooseCollection')}</Label>
        <Select size="small" value={model?.id ?? ''} onValueChange={value => { setChoice(''); setTarget(value) }} disabled={busy}>
          <Select.Trigger id={id} className="w-40 max-w-full min-w-0 [&>span]:truncate"><Select.Value placeholder={t('media.chooseCollection')} /></Select.Trigger>
          <Select.Content>{models.map(option => <Select.Item key={option.id} value={option.id}>{option.label}</Select.Item>)}</Select.Content>
        </Select>
      </div>}
      {destinations && destinations.length > 1 && <Select size="small" value={destination ?? ''} onValueChange={setChoice} disabled={busy}>
        <Select.Trigger aria-label={t('media.destination')}><Select.Value placeholder={t('media.destination')} /></Select.Trigger>
        <Select.Content>{destinations.map(name => <Select.Item key={name} value={name}>{name}</Select.Item>)}</Select.Content>
      </Select>}
      {destinations?.length === 0 && <Text size="small">{t('media.unavailableValue')}</Text>}
      <Input ref={fileInput} type="file" multiple hidden aria-label={t('media.chooseFiles')} accept={accept}
        onChange={event => { if (event.currentTarget.files) add(event.currentTarget.files); event.currentTarget.value = '' }} />
      <Button type="button" size="sm" disabled={!model || needsDestination || busy} onClick={() => fileInput.current?.click()}><Icon icon={icons.action.upload} />{t('media.uploadFiles')}</Button>
      <span className="text-sm text-ui-fg-subtle">{t('media.dropFiles')}</span>
      {statusMessage !== undefined && <Text size="small" role="alert" className="wrap-anywhere text-ui-fg-error">{messageText(t, statusMessage)}</Text>}
    </div>
    {!!uploads.length && <div className="mt-3 border-t border-ui-border-base pt-2 [&>ul]:max-h-48 [&>ul]:overflow-auto [&_li]:grid [&_li]:grid-cols-[minmax(0,1fr)_auto] [&_li]:gap-x-3 [&_li]:gap-y-1 [&_li]:py-1.5 [&_li]:wrap-anywhere [&_small]:col-span-full [&_small]:text-ui-fg-subtle">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="small" role="status">{t('media.uploadedCount', { count: complete, total: uploads.length })}</Text>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {busy ? <Button type="button" variant="secondary" size="sm" loading={stopping}
          onClick={() => { stop.current = true; setStopping(true); for (const controller of activeUploads.current.values()) controller.abort() }}>
            <Icon icon={icons.control.close} />{t('media.stopUploads')}
          </Button> :
            <>
              {!!retryable.length && <Button type="button" size="sm" variant="secondary" onClick={() => {
                const keys = new Set(retryable.map(item => item.id))
                setUploads(current => current.map(item => keys.has(item.id) ? { ...item, status: 'waiting' } : item))
                void run(retryable)
              }}><Icon icon={icons.action.refresh} />{t('media.retryFailed')}</Button>}
              <Button type="button" size="sm" variant="ghost" onClick={() => setUploads([])}><Icon icon={icons.control.close} />{t('media.closeQueue')}</Button>
            </>}
        </div>
      </div>
      <ul>{uploads.map(item => <li key={item.id}>
        <span>{item.file.name}</span><StatusBadge color={uploadColors[item.status]}>{t(`media.uploadStatus.${item.status}`)}</StatusBadge>
        {item.status === 'uploading' && item.progress !== undefined && <progress className="col-span-full h-1.5 w-full accent-ui-button-inverted" aria-label={t('media.uploadProgress', { percent: Math.floor(item.progress) })} value={item.progress} max={100} />}
        {item.error !== undefined && <small>{messageText(t, item.error)}</small>}
      </li>)}</ul>
    </div>}
  </section>
}
