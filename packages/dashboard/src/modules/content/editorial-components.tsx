import { useTranslation } from 'react-i18next'
import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { ChatBubble, ChevronDownMini, EllipsisHorizontal, GlobeEurope, History, ArrowsPointingOut, Link, SquareTwoStack, ArrowUturnLeft, ArrowUpTray, Language } from '@medusajs/icons'
import { allLocaleOption } from '../../core/workspace/locale-scope.js'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import type { DashboardBootstrap, DashboardModel } from '@klnap/cms-backend/dashboard-contract'
import { Button, clx, DropdownMenu, Heading, IconButton, Label, StatusBadge, Text, Tooltip } from '@medusajs/ui'

export function PageHeading({ title, subtitle, titleActions, actions }: { title: string; subtitle?: string | undefined; titleActions?: ReactNode; actions?: ReactNode }) {
  return <div className="flex flex-wrap items-start justify-between gap-3 py-2">
    <div className="min-w-0 flex-1 wrap-anywhere">
      {titleActions ? <div className="flex min-w-0 items-center gap-1.5">
        <Heading level="h1" className="min-w-0 wrap-anywhere">{title}</Heading>
        <div className="shrink-0">{titleActions}</div>
      </div> : <Heading level="h1">{title}</Heading>}
      {subtitle && <Text size="small" className="mt-1 text-ui-fg-subtle">{subtitle}</Text>}
    </div>
    {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
  </div>
}

export const editorialMenuDensity = "p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5"

export function FieldActions({ label, onHistory, onReview, onUseDefault, triggerRef, onComments, unresolvedComments, onCopyLink, onCopyValue, onPasteValue, onFocus, onUndo, onRedo, copyFromLocales, translateFromLocales }: {
  label: string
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
  copyFromLocales?: readonly { locale: string; label: string; onSelect(): void }[] | undefined
  translateFromLocales?: readonly { locale: string; label: string; onSelect(): void }[] | undefined
}) {
  const { t } = useTranslation('dashboard')
  const fallbackTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? fallbackTrigger
  const hasReviewActions = Boolean(onComments || onHistory || onReview)
  const hasFieldActions = Boolean(onFocus || onCopyLink || onCopyValue || onPasteValue || onUndo || onRedo || onUseDefault || copyFromLocales?.length || translateFromLocales?.length)
  if (!hasReviewActions && !hasFieldActions) return null
  return <DropdownMenu>
    <Tooltip content={t('editor.fields.actions')}>
      <DropdownMenu.Trigger asChild>
        <IconButton ref={trigger} type="button" size="small" variant="transparent" aria-label={t('editor.fields.accessibleActions', { field: label })}>
          <EllipsisHorizontal aria-hidden="true" />
        </IconButton>
      </DropdownMenu.Trigger>
    </Tooltip>
    <DropdownMenu.Content align="end" className={editorialMenuDensity}>
      {hasReviewActions && <DropdownMenu.Group>
        <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.fieldReview')}</DropdownMenu.Label>
        {onComments && <DropdownMenu.Item onSelect={() => {
          const opener = trigger.current
          window.requestAnimationFrame(() => onComments(opener))
        }}><ChatBubble className="me-2 shrink-0" aria-hidden="true" />{t('editor.document.comments')}{Boolean(unresolvedComments) && <Text as="span" size="xsmall" className="ms-auto text-ui-fg-subtle" aria-label={t('comments.threads.openThreadCount', { count: unresolvedComments })}>{unresolvedComments}</Text>}</DropdownMenu.Item>}
        {onHistory && <DropdownMenu.Item onSelect={onHistory}><History className="me-2 shrink-0" aria-hidden="true" />{t('editor.fields.viewHistory')}</DropdownMenu.Item>}
        {onReview && <DropdownMenu.Item onSelect={onReview}><Language className="me-2 shrink-0" aria-hidden="true" />{t('editor.document.reviewTranslation')}</DropdownMenu.Item>}
      </DropdownMenu.Group>}
      {hasReviewActions && hasFieldActions && <DropdownMenu.Separator />}
      {hasFieldActions && <DropdownMenu.Group>
        <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.fieldActions')}</DropdownMenu.Label>
        {onFocus && <DropdownMenu.Item onSelect={onFocus}><ArrowsPointingOut className="me-2 shrink-0" aria-hidden="true" />{t('editor.fields.focus')}</DropdownMenu.Item>}
        {onCopyLink && <DropdownMenu.Item onSelect={onCopyLink}><Link className="me-2 shrink-0" aria-hidden="true" />{t('editor.fields.copyLink')}</DropdownMenu.Item>}
        {onCopyValue && <DropdownMenu.Item onSelect={onCopyValue}><SquareTwoStack className="me-2 shrink-0" aria-hidden="true" />{t('editor.fields.copyValue')}</DropdownMenu.Item>}
        {onPasteValue && <DropdownMenu.Item onSelect={onPasteValue}><ArrowUpTray className="me-2 shrink-0" aria-hidden="true" />{t('editor.fields.pasteValue')}</DropdownMenu.Item>}
        {Boolean(copyFromLocales?.length) && <DropdownMenu.SubMenu>
          <DropdownMenu.SubMenuTrigger><GlobeEurope className="me-2 shrink-0" aria-hidden="true" />{t('localization.copyFromLocale')}</DropdownMenu.SubMenuTrigger>
          <DropdownMenu.SubMenuContent className={editorialMenuDensity}>
            {copyFromLocales?.map(source => <DropdownMenu.Item key={source.locale} onSelect={source.onSelect}>{source.label}</DropdownMenu.Item>)}
          </DropdownMenu.SubMenuContent>
        </DropdownMenu.SubMenu>}
        {Boolean(translateFromLocales?.length) && <DropdownMenu.SubMenu>
          <DropdownMenu.SubMenuTrigger><Language className="me-2 shrink-0" aria-hidden="true" />{t('localization.translateFromLocale')}</DropdownMenu.SubMenuTrigger>
          <DropdownMenu.SubMenuContent className={editorialMenuDensity}>
            {translateFromLocales?.map(source => <DropdownMenu.Item key={source.locale} onSelect={source.onSelect}>{source.label}</DropdownMenu.Item>)}
          </DropdownMenu.SubMenuContent>
        </DropdownMenu.SubMenu>}
        {onUndo && <DropdownMenu.Item onSelect={onUndo}><ArrowUturnLeft className="me-2 shrink-0" aria-hidden="true" />{t('editor.fields.undoPaste')}</DropdownMenu.Item>}
        {onRedo && <DropdownMenu.Item onSelect={onRedo}>{t('editor.fields.redoPaste')}</DropdownMenu.Item>}
        {onUseDefault && <DropdownMenu.Item onSelect={onUseDefault}>{t('editor.fields.useDefault')}</DropdownMenu.Item>}
      </DropdownMenu.Group>}
    </DropdownMenu.Content>
  </DropdownMenu>
}

export function getDocumentTitle(model: DashboardModel, values: Readonly<Record<string, unknown>>): string | undefined {
  const title = model.titleField ? values[model.titleField] : undefined
  return typeof title === 'string' && title.trim() ? title : undefined
}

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
  const toolbarRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current
    const shell = toolbar?.closest<HTMLElement>('[data-dashboard-shell]')
    if (!fullWidthDivider || !toolbar || !shell) return
    const sync = () => shell.style.setProperty('--dashboard-document-toolbar-height', `${toolbar.getBoundingClientRect().height}px`)
    const observer = new ResizeObserver(sync)
    observer.observe(toolbar, { box: 'border-box' })
    sync()
    return () => {
      observer.disconnect()
      shell.style.removeProperty('--dashboard-document-toolbar-height')
    }
  }, [fullWidthDivider])
  return <section ref={toolbarRef} aria-label={t('editor.document.toolbar')} className={clx(
    'sticky top-0 z-10 min-w-0 border-b py-2',
    fullWidthDivider
      ? 'border-b-transparent bg-[color:var(--dashboard-content-bg,var(--color-ui-bg-subtle))] after:pointer-events-none after:absolute after:-bottom-px after:left-1/2 after:w-[100cqw] after:-translate-x-1/2 after:border-b after:border-ui-border-base'
      : 'border-ui-border-base bg-ui-bg-subtle',
    className,
  )}>
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
      {(status || saveState) && <div className="flex min-w-0 flex-wrap items-center gap-2">{status}{saveState}</div>}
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
  const primary = <Button type="button" size="small" isLoading={publishing} disabled={publishing || Boolean(reason)} aria-busy={publishing}
    className={clx('min-w-0', locales && 'rounded-e-none shadow-none focus-visible:z-10 disabled:shadow-none')}
    aria-label={accessibleName} aria-description={reason} onClick={() => onPublish(scope)}><span className="truncate">{label}</span></Button>
  if (!locales) return primary

  return <div role="group" aria-label={t('editor.document.publication')} className="isolate inline-flex min-w-0 max-w-full rounded-md shadow-buttons-inverted">
    {primary}
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="small" aria-label={t('publishing.moreActions')} disabled={publishing || !mayPublish}
          className="shrink-0 rounded-s-none border-s border-ui-contrast-border-base px-1.5 shadow-none focus-visible:z-10 disabled:shadow-none">
          <ChevronDownMini aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" className={`${editorialMenuDensity} max-h-(--radix-dropdown-menu-content-available-height) max-w-(--radix-dropdown-menu-content-available-width)`}>
        {scope !== allLocaleOption && <DropdownMenu.Item disabled={publishing || Boolean(blockReason(allLocaleOption))} onSelect={() => onPublish(allLocaleOption)}>
          <GlobeEurope className="me-2 shrink-0" aria-hidden="true" />{t('publishing.publishAll')}
        </DropdownMenu.Item>}
        {locales.filter(locale => locale !== scope).map(locale => {
          const label = t('publishing.publishLocale', { locale: localeName(locale, localeMetadata) })
          return <DropdownMenu.Item key={locale} disabled={publishing || Boolean(blockReason(locale))} textValue={label} onSelect={() => onPublish(locale)}>
            <LocaleLabel locale={locale} metadata={localeMetadata} wrap label={label} />
          </DropdownMenu.Item>
        })}
      </DropdownMenu.Content>
    </DropdownMenu>
  </div>
}

export function SharedFieldIndicator() {
  const { t } = useTranslation('dashboard')
  const sharedFieldLabel = t('editor.fields.sharedLabel')
  return <Tooltip content={sharedFieldLabel} className="whitespace-nowrap">
    <span role="img" aria-label={sharedFieldLabel} tabIndex={0}
      className="inline-flex shrink-0 rounded-sm text-ui-fg-muted focus-visible:outline-2 focus-visible:outline-ui-border-interactive">
      <GlobeEurope aria-hidden="true" />
    </span>
  </Tooltip>
}

export function FieldLabel({ id, htmlFor, label, optional, required, shared }: {
  id?: string
  htmlFor: string
  label: string
  optional?: boolean
  required?: boolean | undefined
  shared?: boolean | undefined
}) {
  const { t } = useTranslation('dashboard')
  return <div className="flex min-w-0 items-center gap-2">
    <Label id={id} htmlFor={htmlFor} className="flex min-w-0 items-center gap-2" size="small" weight="plus">
      <span className="min-w-0 wrap-anywhere">{label}</span>
      {optional && <Text as="span" size="small" className="shrink-0 text-ui-fg-muted">{t('editor.fields.optional')}</Text>}
      {required && <RequiredFieldIndicator />}
    </Label>
    {shared && <SharedFieldIndicator />}
  </div>
}

export function RequiredFieldIndicator({ announce = false }: { announce?: boolean }) {
  const { t } = useTranslation('dashboard')
  return <>
    <span aria-hidden="true" className="shrink-0 text-ui-fg-muted">*</span>
    {announce && <Text as="span" className="sr-only">{t('editor.fields.required')}</Text>}
  </>
}

/** Common label, description, field actions, control and validation composition. */
export function FieldLayout({ id, label, required, showOptional = true, description, actions, error, shared, inlineControl, children }: {
  id: string
  label: string
  required?: boolean | undefined
  showOptional?: boolean | undefined
  description?: string | undefined
  actions?: ReactNode | undefined
  error?: string | undefined
  shared?: boolean | undefined
  inlineControl?: boolean
  children: ReactNode
}) {
  return <div className="grid min-w-0 gap-2 py-3" data-invalid={Boolean(error)}>
    <div className="grid min-w-0 gap-1">
      <div className="flex items-center justify-between gap-3">
      <FieldLabel id={`${id}-label`} htmlFor={id} label={label} optional={showOptional && required === false} required={required} shared={shared} />
        {(actions || inlineControl) && <div className="flex shrink-0 items-center gap-2">{actions}{inlineControl && children}</div>}
      </div>
      {description && <Text as="p" id={`${id}-description`} size="xsmall" className="text-ui-fg-muted">{description}</Text>}
    </div>
    {!inlineControl && children}
    {error && <p id={`${id}-error`} className="txt-xsmall text-ui-fg-error" role="alert">{error}</p>}
  </div>
}

export function DocumentStatus({ status }: { status: 'draft' | 'published' | 'modified' | 'missing' }) {
  const color = status === 'published' ? 'green' : status === 'modified' ? 'orange' : 'grey'
  const { t } = useTranslation('dashboard')
  const label = t(`common.status.${status}`)
  return <StatusBadge color={color}>{label}</StatusBadge>
}
