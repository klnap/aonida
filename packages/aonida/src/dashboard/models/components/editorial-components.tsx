import { Icon } from '../../components/ui/icon.js'
import { useTranslation } from 'react-i18next'
import { useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { icons } from '../../components/icons.js'
import { allLocaleOption } from '../../workspace/locale-scope.js'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import { LocaleFlag } from '../../components/locale-flag.js'
import type { DashboardBootstrap, DashboardModel } from 'aonida/contracts/dashboard'
import { cn as clx } from 'tailwind-variants/merge'
import { Button } from '../../components/ui/button.js'
import { ButtonGroup } from '../../components/ui/button-group.js'
import { IconButton } from '../../components/ui/button.js'
import { Field, FieldDescription, FieldError, FieldLabel as ShadcnFieldLabel, FieldOptionalText } from '../../components/ui/field.js'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../components/ui/dialog.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Tooltip } from '../../components/ui/tooltip.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'

export { PageHeading } from '../../layouts/page.js'

export const editorialMenuDensity = "p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5"

export function useFieldInformation(label: string, value: string | undefined, trigger: RefObject<HTMLButtonElement | null>) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const description = value?.trim()
  if (!description) return {}
  return {
    item: <DropdownMenu.Item onSelect={() => requestAnimationFrame(() => {
      if (trigger.current?.isConnected) setOpen(true)
    })}><Icon icon={icons.status.info} />{t('editor.fields.aboutField')}</DropdownMenu.Item>,
    dialog: <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent finalFocus={trigger}>
        <DialogHeader><DialogTitle className="wrap-anywhere">{label}</DialogTitle></DialogHeader>
        <DialogBody>
          <DialogDescription className="whitespace-pre-wrap wrap-anywhere">{description}</DialogDescription>
        </DialogBody>
      </DialogContent>
    </Dialog>,
  }
}

type FieldLocaleAction = { locale: string; label: string; flag?: string | null | undefined; onSelect(): void }

export function FieldActions({ label, description, onHistory, onReview, onUseDefault, triggerRef, onComments, unresolvedComments, onCopyLink, onCopyValue, onPasteValue, onFocus, onUndo, onRedo, copyFromLocales, translateFromLocales, listActions }: {
  label: string
  description?: string | undefined
  onHistory?: (() => void) | undefined
  onReview?: (() => void) | undefined
  onUseDefault?: (() => void) | undefined
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined
  onComments?: ((opener: HTMLButtonElement | null) => void) | undefined
  unresolvedComments?: number | undefined
  onCopyLink?: (() => void) | undefined
  onCopyValue?: (() => void) | undefined
  onPasteValue?: (() => void) | undefined
  onFocus?: (() => void) | undefined
  onUndo?: (() => void) | undefined
  onRedo?: (() => void) | undefined
  listActions?: { paste?: () => void; undo?: () => void; redo?: () => void } | undefined
  copyFromLocales?: readonly FieldLocaleAction[] | undefined
  translateFromLocales?: readonly FieldLocaleAction[] | undefined
}) {
  const { t } = useTranslation('dashboard')
  const fallbackTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? fallbackTrigger
  const information = useFieldInformation(label, description, trigger)
  const paste = listActions?.paste ?? onPasteValue
  const undo = listActions?.undo ?? onUndo
  const redo = listActions?.redo ?? onRedo
  const hasReviewActions = Boolean(onComments || onHistory || onReview)
  const hasFieldActions = Boolean(information.item || onFocus || onCopyLink || onCopyValue || paste || undo || redo || onUseDefault || copyFromLocales?.length || translateFromLocales?.length)
  if (!hasReviewActions && !hasFieldActions) return null
  return <><DropdownMenu>
    <Tooltip content={t('editor.fields.actions')}>
      <DropdownMenu.Trigger asChild>
        <IconButton ref={trigger} type="button" size="small" variant="ghost"
          className="text-ui-fg-muted hover:text-ui-fg-base focus-visible:text-ui-fg-base aria-expanded:text-ui-fg-base"
          aria-label={t('editor.fields.accessibleActions', { field: label })}>
          <Icon icon={icons.control.menu} />
        </IconButton>
      </DropdownMenu.Trigger>
    </Tooltip>
    <DropdownMenu.Content align="end">
      {hasReviewActions && <DropdownMenu.Group>
        <DropdownMenu.Label>{t('editor.menus.fieldReview')}</DropdownMenu.Label>
        {onComments && <DropdownMenu.Item onSelect={() => {
          const opener = trigger.current
          window.requestAnimationFrame(() => onComments(opener))
        }}><Icon icon={icons.content.comments} />{t('editor.document.comments')}{Boolean(unresolvedComments) && <Text as="span" size="xsmall" className="ms-auto text-ui-fg-subtle" aria-label={t('comments.threads.openThreadCount', { count: unresolvedComments })}>{unresolvedComments}</Text>}</DropdownMenu.Item>}
        {onHistory && <DropdownMenu.Item onSelect={onHistory}><Icon icon={icons.action.history} />{t('editor.fields.viewHistory')}</DropdownMenu.Item>}
        {onReview && <DropdownMenu.Item onSelect={onReview}><Icon icon={icons.localization.translation} />{t('editor.document.reviewTranslation')}</DropdownMenu.Item>}
      </DropdownMenu.Group>}
      {hasReviewActions && hasFieldActions && <DropdownMenu.Separator />}
      {hasFieldActions && <DropdownMenu.Group>
        <DropdownMenu.Label>{t('editor.menus.fieldActions')}</DropdownMenu.Label>
        {information.item}
        {onFocus && <DropdownMenu.Item onSelect={onFocus}><Icon icon={icons.control.expand} />{t('editor.fields.focus')}</DropdownMenu.Item>}
        {onCopyLink && <DropdownMenu.Item onSelect={onCopyLink}><Icon icon={icons.action.copyLink} />{t('editor.fields.copyLink')}</DropdownMenu.Item>}
        {onCopyValue && <DropdownMenu.Item onSelect={onCopyValue}><Icon icon={icons.action.copy} />{t('editor.fields.copyValue')}</DropdownMenu.Item>}
        {paste && <DropdownMenu.Item onSelect={paste}><Icon icon={icons.action.paste} />{t(listActions?.paste ? 'editor.fields.array.pasteNew' : 'editor.fields.pasteValue')}</DropdownMenu.Item>}
        {Boolean(copyFromLocales?.length) && <DropdownMenu.SubMenu>
          <DropdownMenu.SubMenuTrigger><Icon icon={icons.action.copy} />{t('localization.copyFromLocale')}</DropdownMenu.SubMenuTrigger>
          <DropdownMenu.SubMenuContent>
            {copyFromLocales?.map(source => <DropdownMenu.Item key={source.locale} onSelect={source.onSelect}><LocaleFlag flag={source.flag} />{source.label}</DropdownMenu.Item>)}
          </DropdownMenu.SubMenuContent>
        </DropdownMenu.SubMenu>}
        {Boolean(translateFromLocales?.length) && <DropdownMenu.SubMenu>
          <DropdownMenu.SubMenuTrigger><Icon icon={icons.localization.translation} />{t('localization.translateFromLocale')}</DropdownMenu.SubMenuTrigger>
          <DropdownMenu.SubMenuContent>
            {translateFromLocales?.map(source => <DropdownMenu.Item key={source.locale} onSelect={source.onSelect}><LocaleFlag flag={source.flag} />{source.label}</DropdownMenu.Item>)}
          </DropdownMenu.SubMenuContent>
        </DropdownMenu.SubMenu>}
        {undo && <DropdownMenu.Item onSelect={undo}><Icon icon={icons.editor.undo} />{t(listActions?.undo ? 'editor.fields.array.undo' : 'editor.fields.undoPaste')}</DropdownMenu.Item>}
        {redo && <DropdownMenu.Item onSelect={redo}><Icon icon={icons.editor.redo} />{t(listActions?.redo ? 'editor.fields.array.redo' : 'editor.fields.redoPaste')}</DropdownMenu.Item>}
        {onUseDefault && <DropdownMenu.Item onSelect={onUseDefault}><Icon icon={icons.action.restore} />{t('editor.fields.useDefault')}</DropdownMenu.Item>}
      </DropdownMenu.Group>}
    </DropdownMenu.Content>
  </DropdownMenu>{information.dialog}</>
}

export { getDocumentTitle } from 'aonida/contracts/dashboard'

export function DocumentToolbar({ status, saveState, tools, primaryAction, overflowAction, separatePrimaryAction, fullWidthDivider, className }: {
  status?: ReactNode
  saveState?: ReactNode
  tools?: ReactNode
  primaryAction?: ReactNode
  overflowAction?: ReactNode
  separatePrimaryAction?: boolean
  fullWidthDivider?: boolean
  className?: string
}) {
  const { t } = useTranslation('dashboard')
  return <section aria-label={t('editor.document.toolbar')} className={clx(
    'sticky top-[var(--workspace-header-height,0px)] z-10 min-w-0 border-b py-2',
    fullWidthDivider
      ? 'border-b-transparent bg-ui-bg-base after:pointer-events-none after:absolute after:-bottom-px after:start-[calc((100%-100cqw)/2)] after:w-[100cqw] after:border-b after:border-ui-border-base'
      : 'border-ui-border-base bg-ui-bg-subtle',
    className,
  )}>
    <div className="@container flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
      {(status || saveState) && <div className="flex min-w-0 basis-full flex-wrap items-center gap-2 @xl:basis-auto">{status}{saveState}</div>}
      {(tools || primaryAction || overflowAction) && <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
        {tools && <div className="flex flex-wrap items-center justify-end gap-1 empty:hidden">{tools}</div>}
        {(primaryAction || overflowAction) && <div className="flex min-w-0 max-w-full items-center gap-2 sm:gap-3">
          {tools && primaryAction && separatePrimaryAction && <span aria-hidden="true" className="h-5 shrink-0 border-s border-ui-border-base" />}
          {primaryAction}
          {overflowAction}
        </div>}
      </div>}
    </div>
  </section>
}

export function PublicationAction({ scope, locales, localeMetadata, publishing, mayPublish, blockReason, onPublish }: {
  scope: string | undefined
  locales?: readonly string[] | undefined
  localeMetadata?: DashboardBootstrap['localeMetadata']
  publishing: boolean
  mayPublish: boolean
  blockReason(scope: string | undefined): string | undefined
  onPublish(scope: string | undefined): void
}) {
  const { t } = useTranslation('dashboard')
  const label = scope === allLocaleOption ? t('publishing.publishAll') : t('publishing.publish')
  const accessibleName = scope && scope !== allLocaleOption ? t('publishing.publishLocale', { locale: localeName(scope, localeMetadata) }) : label
  const reason = blockReason(scope)
  const primary = <Button type="button" size="sm" loading={publishing} disabled={Boolean(reason)}
    className={clx('min-w-0', locales && 'rounded-e-none shadow-none focus-visible:z-10 disabled:shadow-none')}
    aria-label={accessibleName} aria-description={reason} onClick={() => onPublish(scope)}><Icon icon={icons.action.publish} /><span className="truncate">{label}</span></Button>
  if (!locales) return primary

  return <ButtonGroup aria-label={t('editor.document.publication')} className="isolate inline-flex min-w-0 max-w-full rounded-md shadow-xs">
    {primary}
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="sm" aria-label={t('publishing.moreActions')} disabled={publishing || !mayPublish}
          className="shrink-0 rounded-s-none border-s border-ui-border-base px-1.5 shadow-none focus-visible:z-10 disabled:shadow-none">
          <Icon icon={icons.control.caretDown} />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" className={`${editorialMenuDensity} max-h-(--available-height) max-w-(--available-width)`}>
        {scope !== allLocaleOption && <DropdownMenu.Item disabled={publishing || Boolean(blockReason(allLocaleOption))} onSelect={() => onPublish(allLocaleOption)}>
          <LocaleFlag />{t('publishing.publishAll')}
        </DropdownMenu.Item>}
        {locales.filter(locale => locale !== scope).map(locale => {
          const label = t('publishing.publishLocale', { locale: localeName(locale, localeMetadata) })
          return <DropdownMenu.Item key={locale} disabled={publishing || Boolean(blockReason(locale))} textValue={label} onSelect={() => onPublish(locale)}>
            <LocaleLabel locale={locale} metadata={localeMetadata} wrap label={label} />
          </DropdownMenu.Item>
        })}
      </DropdownMenu.Content>
    </DropdownMenu>
  </ButtonGroup>
}

export function SharedFieldIndicator() {
  const { t } = useTranslation('dashboard')
  const sharedFieldLabel = t('editor.fields.sharedLabel')
  return <Tooltip content={sharedFieldLabel} className="whitespace-nowrap">
    <span role="img" aria-label={sharedFieldLabel} tabIndex={0}
      className="inline-flex shrink-0 rounded-sm text-ui-fg-subtle focus-visible:outline-2 focus-visible:outline-ui-border-interactive">
      <Icon icon={icons.localization.shared} size={14} />
    </span>
  </Tooltip>
}

export function FieldLabel({ id, htmlFor, label, optional, shared }: {
  id?: string
  htmlFor?: string | undefined
  label: string
  optional?: boolean
  shared?: boolean | undefined
}) {
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
    {htmlFor
      ? <ShadcnFieldLabel id={id} htmlFor={htmlFor} optional={optional} className="min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 txt-small-plus text-ui-fg-base">
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </ShadcnFieldLabel>
      : <><span id={id} className="min-w-0 txt-small-plus text-ui-fg-base wrap-anywhere">{label}</span>{optional && <FieldOptionalText />}</>}
    {shared && <SharedFieldIndicator />}
  </div>
}

export function RequiredFieldText() {
  const { t } = useTranslation('dashboard')
  return <span className="sr-only">{' '}{t('editor.fields.required')}</span>
}

/** Common label, description, field actions, control and validation composition. */
export function FieldLayout({ id, label, required, showOptional = true, description, actions, error, shared, inlineControl, labelAsText, status, metadata,
  reserveValidation = true, children }: {
  id: string
  label: string
  required?: boolean | undefined
  showOptional?: boolean | undefined
  description?: string | undefined
  actions?: ReactNode | undefined
  error?: string | undefined
  shared?: boolean | undefined
  inlineControl?: boolean
  labelAsText?: boolean
  status?: ReactNode
  metadata?: ReactNode
  reserveValidation?: boolean
  children: ReactNode
}) {
  return <Field data-slot="document-field" aria-labelledby={`${id}-label`} className="min-w-0 gap-1.5 py-1.5 data-[invalid=true]:text-ui-fg-base" data-invalid={error ? true : undefined}>
    <div data-slot="document-field-header" className="flex min-h-7 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <FieldLabel id={`${id}-label`} htmlFor={labelAsText ? undefined : id} label={label} optional={showOptional && required === false} shared={shared} />
        {status}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden">
        {actions}{inlineControl && children}
      </div>
    </div>
    {description && <FieldDescription id={`${id}-description`} className="mt-0! txt-small wrap-anywhere">{description}</FieldDescription>}
    {!inlineControl && <div data-slot="document-field-control" data-invalid={error ? true : undefined} className="min-w-0">{children}</div>}
    <FieldError id={`${id}-error`} reserveSpace={reserveValidation}>{error}</FieldError>
    {metadata && <div className="grid min-w-0 gap-0.5 empty:hidden">{metadata}</div>}
  </Field>
}

export function DocumentStatus({ status, compact = false }: { status: 'draft' | 'published' | 'modified' | 'missing'; compact?: boolean }) {
  const { t } = useTranslation('dashboard')
  const label = t(`common.status.${status}`)
  const markers = <span aria-hidden="true" className="inline-flex items-center gap-1">
    {(status === 'published' || status === 'modified') && <span className="size-2 rounded-xs bg-ui-tag-green-text" />}
    {(status === 'draft' || status === 'modified') && <span className="size-2 rounded-xs bg-[#F97316]" />}
  </span>
  if (!compact) return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-normal text-ui-fg-subtle">{status !== 'missing' && markers}{label}</span>

  const description = status === 'modified' ? t('common.status.publishedWithDraft') : label
  return <Tooltip content={description}>
    <span role="img" aria-label={description} className="inline-flex min-h-5 min-w-5 items-center align-middle">
      {status === 'missing' ? <span aria-hidden="true">—</span> : markers}
    </span>
  </Tooltip>
}
