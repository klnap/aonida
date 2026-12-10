import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { useBootstrap } from '../../core/api/dashboard-queries.js'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/button.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { InlineError } from '../../components/dashboard-states.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { isUnavailableResource } from '../../core/workspace/workspace-access.js'
import type { MediaIdentity, MediaKind } from '@aonida/runtime/browser'
import type { DashboardClient } from '../../core/api/client.js'
import type { DashboardDocument, DashboardMediaMetadata } from '@aonida/runtime/dashboard-contract'
import { MediaWorkspace } from './media-workspace.js'
import type { MediaSelection } from './media-workspace.js'
import { mediaKey, posterTarget } from '../../core/api/media-state.js'
import type { MediaViewState } from '../../core/api/media-state.js'
import { isDashboardMessage, message, messageText } from '../../i18n/errors.js'
import { DashboardRequestError } from '@aonida/runtime/dashboard-contract'

export interface AssetChoice {
  readonly model: string
  readonly document: DashboardDocument
  readonly metadata: DashboardMediaMetadata
  readonly posterModel?: string
}

export function AssetPicker({ client, mode = 'single', collections, kinds, initialSelection = [], maxSelection = 100, droppedFiles, onClose, onSelect }: {
  client: DashboardClient
  mode?: 'single' | 'multiple'
  collections?: readonly string[] | undefined
  kinds?: readonly MediaKind[] | undefined
  initialSelection?: readonly MediaIdentity[] | undefined
  maxSelection?: number
  droppedFiles?: readonly File[] | undefined
  onClose(): void
  onSelect(choices: readonly AssetChoice[]): void
}) {
  const { t } = useTranslation('dashboard')
  const bootstrap = useBootstrap()
  const availableBootstrap = isUnavailableResource(bootstrap.error) ? undefined : bootstrap.data
  const [opener] = useState(() => globalThis.document?.activeElement)
  const [view, setView] = useState<MediaViewState>({})
  const [selection, setSelection] = useState<MediaSelection>(() => new Map(
    initialSelection.filter(asset => !collections || collections.includes(asset.model))
      .slice(0, mode === 'single' ? 1 : maxSelection).map(asset => [mediaKey(asset), asset]),
  ))
  const [busy, setBusy] = useState(false)
  const confirming = useRef(false)
  const [nested, setNested] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<unknown>()

  const canConfirm = Boolean(availableBootstrap && selection.size > 0 && selection.size <= maxSelection && !uploading)

  async function confirm() {
    if (!canConfirm || confirming.current) return
    confirming.current = true
    setBusy(true)
    setError(undefined)
    try {
      const identities = [...selection.values()]
      const choices: AssetChoice[] = []
      for (let offset = 0; offset < identities.length; offset += 4) {
        const batch = await Promise.all(identities.slice(offset, offset + 4).map(async asset => {
          const [result, metadata] = await Promise.all([
            client.getDocument(asset.model, asset.id),
            client.getAssetMetadata(asset.model, asset.id),
          ])
          if (!result.document || (collections && !collections.includes(asset.model)) || (kinds && !kinds.includes(metadata.kind))) {
            throw message('media.selectUnavailable')
          }
          const reference = posterTarget(availableBootstrap?.models.find(model => model.id === asset.model)?.fields)
          return { model: asset.model, document: result.document, metadata, ...(reference ? { posterModel: reference } : {}) }
        }))
        choices.push(...batch)
      }
      onSelect(choices)
    } catch (cause) {
      setError(cause instanceof DashboardRequestError || isDashboardMessage(cause) ? cause : message('media.selectFailed'))
    } finally { confirming.current = false; setBusy(false) }
  }

  return <FocusModal open onOpenChange={open => { if (!open && !busy && !nested && !uploading) onClose() }}>
    <FocusModal.Content
      onCloseAutoFocus={event => {
        if (opener instanceof HTMLElement && opener.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }) }
      }}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('media.select')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0 p-4 md:px-6">
        <FocusModal.Description className="sr-only">{t('media.chooseForField')}</FocusModal.Description>
        {error !== undefined && <Text size="small" role="alert" className="wrap-anywhere text-destructive">{messageText(t, error)}</Text>}
        {bootstrap.isError && <InlineError error={bootstrap.error} retrying={bootstrap.isFetching} retry={() => void bootstrap.refetch()} />}
        {bootstrap.isPending && <Text size="small" role="status" className="text-muted-foreground">{t('media.loadingCollections')}</Text>}
        {availableBootstrap && <MediaWorkspace client={client} bootstrap={availableBootstrap} mode={mode}
          allowedModels={collections} allowedKinds={kinds} maxSelection={maxSelection} state={view} onStateChange={setView}
          droppedFiles={droppedFiles} onUploadBusy={setUploading}
          onAssetUploaded={droppedFiles ? asset => setSelection(previous => {
            if (previous.size >= maxSelection) return previous
            const next = new Map(previous)
            next.set(mediaKey(asset), asset)
            return next
          }) : undefined}
          selection={selection} onSelectionChange={setSelection} onNestedModal={setNested} />}
      </FocusModal.Body>
      <FocusModal.Footer>
        <Button type="button" loading={busy} disabled={!canConfirm} onClick={() => void confirm()}><Icon icon={icons.control.selected} />{mode === 'multiple' && selection.size ? t('media.selectCount', { count: selection.size }) : t('media.selectAction')}</Button>
      </FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}
