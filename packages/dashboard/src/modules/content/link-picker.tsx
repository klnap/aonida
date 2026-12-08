import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { Popover } from "../../components/ui/popover.js"
import { Select } from "../../components/ui/select.js"
import { Text } from '../../components/ui/typography.js'
import { formatContentLink, isSafeRichTextUrl, parseContentLink } from '@aonida/backend/browser'
import type { DashboardClient } from '../../core/api/client.js'
import { useBootstrap } from '../../core/api/dashboard-queries.js'
import { RelationshipPicker } from './relationship-picker.js'

export function LinkPicker({ client, locale, value, newTab, apply, remove }: {
  client: DashboardClient
  locale?: string | undefined
  value: string
  newTab?: boolean
  apply(href: string, newTab: boolean): void
  remove(): void
}) {
  const { t } = useTranslation('dashboard')
  const bootstrap = useBootstrap().data
  const existing = parseContentLink(value)
  const existingModel = bootstrap?.models.find(model => model.id === existing?.model)
  const [type, setType] = useState<string>(initialType)
  function initialType() { return existing ? (existingModel?.upload ? 'media' : 'document') : value.startsWith('#') ? 'anchor' : 'url' }
  const [url, setUrl] = useState(existing ? '' : value)
  const [target, setTarget] = useState(existing)
  const [model, setModel] = useState(existing?.model ?? '')
  const [blank, setBlank] = useState(newTab ?? false)
  const reference = type === 'document' || type === 'media'
  const models = bootstrap?.models.filter(item => type === 'media' ? Boolean(item.upload) : !item.upload && !item.singleton) ?? []
  const activeModel = models.find(item => item.id === model)
  const href = reference && target && target.model === activeModel?.id ? formatContentLink(target.model, target.id) : reference ? '' : url.trim()
  const valid = isSafeRichTextUrl(href) && (reference || !parseContentLink(href)) && (type !== 'anchor' || href.startsWith('#') && href.length > 1)
  return <div className="grid gap-3">
    <Select value={type} onValueChange={next => { setType(next); setTarget(undefined); setModel('') }}>
      <Select.Trigger aria-label={t('editor.relationships.link.type')}><Select.Value /></Select.Trigger><Select.Content>
        <Select.Item value="url">{t('editor.relationships.link.url')}</Select.Item><Select.Item value="anchor">{t('editor.relationships.link.anchor')}</Select.Item>
        <Select.Item value="document">{t('editor.relationships.link.document')}</Select.Item><Select.Item value="media">{t('editor.relationships.link.media')}</Select.Item>
      </Select.Content>
    </Select>
    {reference ? <>
      <Select value={model} onValueChange={next => { setModel(next); setTarget(undefined) }}>
        <Select.Trigger aria-label={t('editor.relationships.link.collection')}><Select.Value placeholder={t('editor.relationships.link.chooseCollection')} /></Select.Trigger>
        <Select.Content>{models.map(item => <Select.Item key={item.id} value={item.id}>{item.label}</Select.Item>)}</Select.Content>
      </Select>
      {activeModel && <div className="max-h-64 overflow-y-auto pe-1">
        <RelationshipPicker key={activeModel.id} client={client} model={activeModel.id} label={activeModel.label} locale={locale}
          linkOnly value={target?.id ?? null} onChange={id => setTarget(typeof id === 'string' ? { model: activeModel.id, id } : undefined)} />
      </div>}
      {target && activeModel && !activeModel.upload && <Link to={dashboardRoutes.document} params={{ model: target.model, id: target.id }}
        search={{ stage: 'draft', locale }} target="_blank" rel="noopener noreferrer" className="text-sm text-link">{t('editor.relationships.link.inspect')}</Link>}
      <Text size="xsmall" className="text-muted-foreground">{t('editor.relationships.link.publicationAvailability')}</Text>
    </> : <>
      <Label className="grid gap-1">{type === 'anchor' ? t('editor.relationships.link.fragment') : t('editor.relationships.link.url')}
        <Input aria-label={type === 'anchor' ? t('editor.relationships.link.fragment') : t('editor.relationships.link.url')} value={url} onChange={event => setUrl(event.target.value)}
          placeholder={type === 'anchor' ? t('editor.relationships.link.fragmentExample') : t('editor.relationships.link.urlExample')} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); if (valid) apply(href, blank) }
          }} />
      </Label>
      {url && !valid && <Text size="xsmall" className="text-destructive" role="status">{type === 'anchor' ? t('editor.relationships.link.invalidFragment') : t('editor.relationships.link.invalidUrl')}</Text>}
    </>}
    {newTab !== undefined && <Label className="flex items-center gap-2"><Checkbox checked={blank} onCheckedChange={value => setBlank(value === true)} />{t('editor.relationships.link.newTab')}</Label>}
    <div className="flex justify-end gap-2">
      {value && <Button type="button" variant="secondary" size="sm" onClick={remove}><Icon icon={icons.action.unlink} />{t('common.actions.remove')}</Button>}
      <Button type="button" size="sm" disabled={!valid} onClick={() => apply(href, blank)}><Icon icon={icons.control.selected} />{t('common.actions.apply')}</Button>
    </div>
  </div>
}

export function LinkFieldControl({ client, locale, value, disabled, fieldId, describedBy, invalid, onChange }: {
  client: DashboardClient
  locale?: string | undefined
  value: unknown
  disabled: boolean
  fieldId: string
  describedBy?: string | undefined
  invalid?: boolean | undefined
  onChange(value: string | null): void
}) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const input = typeof value === 'string' ? value : ''
  const target = parseContentLink(input)
  const text = target ? `${target.model} / ${target.id}` : input
  return <Popover open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><Button type="button" id={fieldId} data-editorial-control aria-describedby={describedBy} aria-invalid={invalid}
      variant="secondary" disabled={disabled} className="w-full min-w-0 justify-start">
      <span className="truncate">{text || (disabled ? t('editor.relationships.link.noLink') : t('editor.relationships.link.setLink'))}</span>
    </Button></Popover.Trigger>
    <Popover.Content className="w-[min(360px,calc(100vw-32px))]" align="start">
      {open && <LinkPicker client={client} locale={locale} value={input} apply={href => { onChange(href); setOpen(false) }}
        remove={() => { onChange(null); setOpen(false) }} />}
    </Popover.Content>
  </Popover>
}
