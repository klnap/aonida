import { Icon } from '../../components/ui/icon.js'
import { MediaEditorSlot } from './media-editor-slot.js'
import { icons } from '../../components/icons.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { Suspense, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AssetUsage } from '@aonida/backend/browser'
import type { DashboardClient } from '../../core/api/client.js'
import { useBootstrap } from '../../core/api/dashboard-queries.js'
import { ListMoveItems } from '../../components/list-item-actions.js'
import { MediaInspector } from './media-inspector.js'
import { AssetPicker } from './media-picker.js'
import { MediaThumbnail, useAssetMetadata } from './media-preview.js'
import { defaultUsage } from './media-usage.js'


export interface GalleryDestination {
  readonly path: string
  readonly label: string
}

type GalleryItemProps = {
  client: DashboardClient
  collection: string
  usage?: AssetUsage | undefined
  fallbackLabel: string
  grip: ReactNode
  index: number
  total: number
  disabled: boolean
  busy: boolean
  selected: boolean
  canRemove: boolean
  visualOnly?: boolean
  onSelect(checked: boolean): void
  onMove(to: number): void
  onReplace(previous: AssetUsage | undefined, next: AssetUsage): void
  onRemove(): void
  onCopy?: (() => void) | undefined
  onCopyLink?: (() => void) | undefined
  onDuplicate?: (() => void) | undefined
  destinations?(): readonly GalleryDestination[]
  onTransfer?(path: string): void
}

export function GalleryItem(props: GalleryItemProps) {
  const { t } = useTranslation('dashboard')
  const { client, usage, disabled, busy, fallbackLabel } = props
  const metadata = useAssetMetadata(client, usage)
  const posterMetadata = useAssetMetadata(client, usage?.poster)
  const bootstrap = useBootstrap().data
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [overlay, setOverlay] = useState<{ kind: 'preview' | 'replace' | 'edit'; original: AssetUsage | undefined }>()
  const pending = useRef<typeof overlay>(undefined)
  const file = metadata.data
  const label = file?.filename ?? (usage?.alt || fallbackLabel)
  const poster = usage?.poster
  const asset = usage ? { model: usage.model, id: usage.assetId, filename: label, createdAt: file?.createdAt ?? '', kind: file?.kind ?? null,
    file: file ?? null, ...(usage.framing ? { framing: usage.framing } : {}),
    ...(poster && posterMetadata.data?.kind === 'image' ? {
      poster: { model: poster.model, id: poster.assetId, file: posterMetadata.data, ...(poster.framing ? { framing: poster.framing } : {}) },
    } : {}),
  } : undefined
  const destinations = open && !disabled && !busy ? props.destinations?.() ?? [] : []
  const organization = !disabled && (props.total > 1 || destinations.length > 0)
  const canEditFraming = props.visualOnly && (file?.kind === 'image' || file?.kind === 'video')
  const schedule = (kind: 'preview' | 'replace' | 'edit') => { pending.current = { kind, original: usage } }

  return <>
    <div className="group relative min-w-0 overflow-hidden rounded-lg bg-muted ring-1 ring-inset ring-border data-[selected=true]:ring-2 data-[selected=true]:ring-ring" data-selected={props.selected}>
      <button type="button" className="block aspect-square w-full overflow-hidden focus-visible:ring-3 focus-visible:ring-ring/30"
        disabled={!asset || !bootstrap} aria-label={t('media.gallery.previewItem', { item: label })}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true })
          setOverlay({ kind: 'preview', original: usage })
        }}>
        {asset && metadata.isPending ? <Skeleton className="size-full rounded-none" /> : asset
          ? <div className="size-full [&>div]:h-full [&>div]:rounded-none"><MediaThumbnail asset={asset} client={client} /></div>
          : <Text size="xsmall" className="p-2 text-muted-foreground">{t('media.gallery.emptyAttachment')}</Text>}
      </button>
      <div className="absolute inset-x-1 top-1 flex items-start justify-between gap-1">
        {!disabled && <div className="flex items-center gap-1 rounded-md bg-background p-0.5">
          {props.grip}
          <Checkbox checked={props.selected} disabled={busy} aria-label={t('editor.fields.array.selectItem', { item: label })}
            onCheckedChange={checked => props.onSelect(checked === true)} />
        </div>}
        {(asset || !disabled) && <DropdownMenu onOpenChange={setOpen}>
          <DropdownMenu.Trigger asChild><IconButton ref={trigger} type="button" size="icon-sm" variant="ghost" className="ms-auto" data-list-item-action
            aria-label={t('editor.fields.array.itemActions', { item: label })}><Icon icon={icons.control.menu} /></IconButton></DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5" onCloseAutoFocus={event => {
            const next = pending.current
            pending.current = undefined
            if (!next) return
            event.preventDefault()
            trigger.current?.focus({ preventScroll: true })
            setOverlay(next)
          }}>
            <DropdownMenu.Group>
              <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('media.gallery.media')}</DropdownMenu.Label>
              {asset && <DropdownMenu.Item disabled={!bootstrap} onSelect={() => schedule('preview')}><Icon icon={icons.action.preview} />{t('media.gallery.preview')}</DropdownMenu.Item>}
              {!disabled && canEditFraming && <DropdownMenu.Item disabled={busy} onSelect={() => schedule('edit')}><Icon icon={icons.action.edit} />{t('media.editFraming')}</DropdownMenu.Item>}
              {!disabled && <DropdownMenu.Item disabled={busy} onSelect={() => schedule('replace')}>{usage ? <Icon icon={icons.action.replace} /> : <Icon icon={icons.navigation.media} />}{t(usage ? 'media.gallery.replace' : 'media.chooseAsset')}</DropdownMenu.Item>}
              {props.onCopyLink && <DropdownMenu.Item onSelect={props.onCopyLink}><Icon icon={icons.action.copyLink} />{t('editor.fields.array.copyLink')}</DropdownMenu.Item>}
              {props.onCopy && <DropdownMenu.Item onSelect={props.onCopy}><Icon icon={icons.action.copy} />{t('editor.fields.array.copy')}</DropdownMenu.Item>}
              {props.onDuplicate && <DropdownMenu.Item disabled={busy} onSelect={props.onDuplicate}><Icon icon={icons.action.duplicate} />{t('editor.fields.array.duplicate')}</DropdownMenu.Item>}
            </DropdownMenu.Group>
            {organization && <>
              <DropdownMenu.Separator />
              <DropdownMenu.Group>
                <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.fields.array.organization')}</DropdownMenu.Label>
                <ListMoveItems index={props.index} total={props.total} disabled={busy} onMove={props.onMove} />
                {destinations.length > 0 && <DropdownMenu.SubMenu>
                  <DropdownMenu.SubMenuTrigger><Icon icon={icons.action.move} />{t('media.gallery.moveTo')}</DropdownMenu.SubMenuTrigger>
                  <DropdownMenu.SubMenuContent className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
                    {destinations.map(destination => <DropdownMenu.Item key={destination.path} onSelect={() => props.onTransfer?.(destination.path)}><Icon icon={icons.action.move} />{destination.label}</DropdownMenu.Item>)}
                  </DropdownMenu.SubMenuContent>
                </DropdownMenu.SubMenu>}
              </DropdownMenu.Group>
            </>}
            {!disabled && <>
              <DropdownMenu.Separator />
              <DropdownMenu.Group>
                <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.removal')}</DropdownMenu.Label>
                <DropdownMenu.Item disabled={busy || !props.canRemove} onSelect={props.onRemove}>
                  <Icon icon={icons.action.remove} />{t('media.gallery.remove')}
                </DropdownMenu.Item>
              </DropdownMenu.Group>
            </>}
          </DropdownMenu.Content>
        </DropdownMenu>}
      </div>
      <Text size="xsmall" className="truncate px-2 py-1 text-muted-foreground" title={label}>{label}</Text>
    </div>
    {overlay?.kind === 'preview' && asset && bootstrap && <MediaInspector asset={asset} client={client}
      bootstrap={{ ...bootstrap, mutationsAllowed: bootstrap.mutationsAllowed === true && !disabled }} placement="drawer" showRecord={false}
      metadata={file ?? undefined}
      previewUsage={props.visualOnly ? overlay.original : undefined}
      registerModal={() => undefined} onClose={() => setOverlay(undefined)} />}
    {!disabled && overlay?.kind === 'replace' && <AssetPicker client={client} collections={[props.collection]}
      kinds={props.visualOnly ? ['image', 'video'] : undefined} onClose={() => setOverlay(undefined)} onSelect={choices => {
        const choice = choices[0]
        if (choice && (choice.model !== overlay.original?.model || choice.document.id !== overlay.original?.assetId)) {
          props.onReplace(overlay.original, defaultUsage(choice))
        }
        setOverlay(undefined)
      }} />}
    {!disabled && overlay?.kind === 'edit' && overlay.original && file && <Suspense fallback={null}><MediaEditorSlot
      model={{ id: overlay.original.model }} document={{ id: overlay.original.assetId, createdAt: '', updatedAt: '' }}
      initialUsage={overlay.original} metadata={file} client={client}
      onUsageSave={next => { props.onReplace(overlay.original, next); setOverlay(undefined) }}
      onClose={() => setOverlay(undefined)} /></Suspense>}
  </>
}
