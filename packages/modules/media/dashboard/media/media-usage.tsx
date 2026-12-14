import { Icon, Button } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { MediaEditorSlot } from './media-editor-slot.js'
import { Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AssetUsage } from '@aonida/modules/browser'
import { normalizeMediaFraming } from '@aonida/modules/browser'
import type { MediaFraming } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import { AssetPicker } from './media-picker.js'
import type { AssetChoice } from './media-picker.js'
import { AssetUsagePreview, useAssetMetadata } from './media-preview.js'


export function defaultUsage(choice: AssetChoice): AssetUsage {
  const { model, document, metadata, posterModel } = choice
  return {
    model, assetId: document.id,
    framing: readFraming(document.framing),
    ...(typeof document.alt === 'string' ? { alt: document.alt } : {}),
    ...(metadata.kind === 'video' && posterModel && typeof document.poster === 'string'
      ? { poster: { model: posterModel, assetId: document.poster, framing: readFraming(document.posterFraming) } } : {}),
  }
}

function readFraming(value: unknown): MediaFraming {
  try { return normalizeMediaFraming(value ?? {}) } catch { return {} }
}

export function AssetUsageControl({ client, model, usage, kind, disabled, crossCollection, inputId, describedBy, invalid, onChange }: {
  client: DashboardClient
  model: string
  usage?: AssetUsage | undefined
  kind?: 'image' | 'video' | undefined
  disabled?: boolean | undefined
  crossCollection?: boolean
  inputId?: string | undefined
  describedBy?: string | undefined
  invalid?: boolean | undefined
  onChange(next: AssetUsage | null): void
}) {
  const { t } = useTranslation('dashboard')
  const [picking, setPicking] = useState(false)
  const [editing, setEditing] = useState(false)
  const metadata = useAssetMetadata(client, usage)
  return <div id={inputId} role="group" aria-labelledby={inputId ? `${inputId}-label` : undefined} aria-label={inputId ? undefined : t('media.chooseForField')} aria-describedby={describedBy}
    aria-invalid={invalid || undefined} data-slot="media-field-control" className="grid w-full min-w-0 max-w-[35rem]">
    <div className={usage ? "grid w-full gap-2 rounded-md border border-ui-border-base bg-ui-bg-component p-2.5" : undefined}>
      {usage && <>
        <div className="min-w-0 [&_figure]:max-w-full [&_figcaption]:pt-1.5 [&_figcaption]:txt-small [&_figcaption]:font-sans! [&_figcaption]:text-ui-fg-subtle [&_figcaption]:wrap-anywhere [&_figure>div:first-child]:overflow-hidden [&_figure>div:first-child]:rounded-sm">
          <AssetUsagePreview usage={usage} client={client} metadata={metadata.data} />
        </div>
        <p className="truncate txt-small text-ui-fg-subtle" title={metadata.data?.filename ?? usage.alt ?? usage.assetId}>
          {metadata.data?.filename ?? usage.alt ?? usage.assetId}
        </p>
      </>}
      {!disabled && <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="secondary" size="sm" onClick={() => setPicking(true)}>{usage ? <Icon icon={icons.action.replace} /> : <Icon icon={icons.navigation.media} />}{usage ? t('media.replaceAsset') : t('media.chooseAsset')}</Button>
        {usage && <Button type="button" variant="secondary" size="sm" disabled={!metadata.data} onClick={() => setEditing(true)}><Icon icon={icons.action.edit} />{t('media.editFraming')}</Button>}
        {usage && <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}><Icon icon={icons.action.remove} />{t('media.removeAsset')}</Button>}
      </div>}
    </div>
    {picking && <ChooseAssetModal client={client} model={crossCollection ? undefined : model} kind={kind} initialSelection={usage ? [{ model: usage.model, id: usage.assetId }] : undefined} onClose={() => setPicking(false)} onSelect={choice => {
      if (usage?.model !== choice.model || usage.assetId !== choice.document.id) onChange(defaultUsage(choice))
      setPicking(false)
    }} />}
    {editing && usage && metadata.data && <Suspense fallback={null}><MediaEditorSlot
      model={{ id: usage.model }} document={{ id: usage.assetId, createdAt: '', updatedAt: '' }}
      initialUsage={usage} metadata={metadata.data} client={client}
      onUsageSave={next => { onChange(next); setEditing(false) }} onClose={() => setEditing(false)}
    /></Suspense>}
  </div>
}

export function ChooseAssetModal({ client, model, kind, initialSelection, onClose, onSelect }: {
  client: DashboardClient
  model?: string | undefined
  kind?: 'image' | 'video' | undefined
  initialSelection?: readonly import('@aonida/modules/browser').MediaIdentity[] | undefined
  onClose(): void
  onSelect(choice: AssetChoice): void
}) {
  return <AssetPicker client={client} collections={model ? [model] : undefined}
    kinds={kind ? [kind] : ['image', 'video']} initialSelection={initialSelection} onClose={onClose}
    onSelect={choices => { if (choices[0]) onSelect(choices[0]) }} />
}
