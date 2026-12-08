import { useTranslation } from 'react-i18next'
import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { icons } from '../../components/icons.js'
import { allLocaleOption } from '../../core/workspace/locale-scope.js'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import { LocaleFlag } from '../../components/locale-flag.js'
import type { DashboardBootstrap, DashboardModel } from '@aonida/backend/dashboard-contract'
import { cn as clx } from 'cn'
import { Button } from '../../components/ui/button.js'
import { ButtonGroup } from '../../components/ui/button-group.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Field, FieldDescription, FieldError, FieldLabel as ShadcnFieldLabel } from '../../components/ui/field.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'

export { PageHeading } from '../../layouts/page.js'

export const editorialMenuDensity = "p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5"

export function FieldActions({ label, onHistory, onReview, onUseDefault, triggerRef, onComments, unresolvedComments, onCopyLink, onCopyValue, onPasteValue, onFocus, onUndo, onRedo, copyFromLocales, translateFromLocales, listActions }: {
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
  listActions?: { paste?: () => void; undo?: () => void; redo?: () => void } | undefined
  copyFromLocales?: readonly { locale: string; label: string; onSelect(): void }[] | undefined
  translateFromLocales?: readonly { locale: string; label: string; onSelect(): void }[] | undefined
}) {
  const { t } = useTranslation('dashboard')
  const fallbackTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? fallbackTrigger
  const paste = listActions?.paste ?? onPasteValue
  const undo = listActions?.undo ?? onUndo
  const redo = listActions?.redo ?? onRedo
  const hasReviewActions = Boolean(onComments || onHistory || onReview)
  const hasFieldActions = Boolean(onFocus || onCopyLink || onCopyValue || paste || undo || redo || onUseDefault || copyFromLocales?.length || translateFromLocales?.length)
  if (!hasReviewActions && !hasFieldActions) return null
  return <DropdownMenu>
    <Tooltip content={t('editor.fields.actions')}>
      <DropdownMenu.Trigger asChild>
        <IconButton ref={trigger} type="button" size="icon-sm" variant="ghost"
          className="text-field-placeholder hover:text-foreground focus-visible:text-foreground aria-expanded:text-foreground"
          aria-label={t('editor.fields.accessibleActions', { field: label })}>
          <icons.control.menu aria-hidden="true" />
        </IconButton>
      </DropdownMenu.Trigger>
    </Tooltip>
    <DropdownMenu.Content align="end">
      {hasReviewActions && <DropdownMenu.Group>
        <DropdownMenu.Label>{t('editor.menus.fieldReview')}</DropdownMenu.Label>
        {onComments && <DropdownMenu.Item onSelect={() => {
          const opener = trigger.current
          window.requestAnimationFrame(() => onComments(opener))
        }}><icons.content.comments aria-hidden="true" />{t('editor.document.comments')}{Boolean(unresolvedComments) && <Text as="span" size="xsmall" className="ms-auto text-muted-foreground" aria-label={t('comments.threads.openThreadCount', { count: unresolvedComments })}>{unresolvedComments}</Text>}</DropdownMenu.Item>}
        {onHistory && <DropdownMenu.Item onSelect={onHistory}><icons.action.history aria-hidden="true" />{t('editor.fields.viewHistory')}</DropdownMenu.Item>}
        {onReview && <DropdownMenu.Item onSelect={onReview}><icons.localization.translation aria-hidden="true" />{t('editor.document.reviewTranslation')}</DropdownMenu.Item>}
      </DropdownMenu.Group>}
      {hasReviewActions && hasFieldActions && <DropdownMenu.Separator />}
      {hasFieldActions && <DropdownMenu.Group>
        <DropdownMenu.Label>{t('editor.menus.fieldActions')}</DropdownMenu.Label>
        {onFocus && <DropdownMenu.Item onSelect={onFocus}><icons.control.expand aria-hidden="true" />{t('editor.fields.focus')}</DropdownMenu.Item>}
        {onCopyLink && <DropdownMenu.Item onSelect={onCopyLink}><icons.action.copyLink aria-hidden="true" />{t('editor.fields.copyLink')}</DropdownMenu.Item>}
        {onCopyValue && <DropdownMenu.Item onSelect={onCopyValue}><icons.action.copy aria-hidden="true" />{t('editor.fields.copyValue')}</DropdownMenu.Item>}
        {paste && <DropdownMenu.Item onSelect={paste}><icons.action.paste aria-hidden="true" />{t(listActions?.paste ? 'editor.fields.array.pasteNew' : 'editor.fields.pasteValue')}</DropdownMenu.Item>}
        {Boolean(copyFromLocales?.length) && <DropdownMenu.SubMenu>
          <DropdownMenu.SubMenuTrigger><icons.localization.language aria-hidden="true" />{t('localization.copyFromLocale')}</DropdownMenu.SubMenuTrigger>
          <DropdownMenu.SubMenuContent>
            {copyFromLocales?.map(source => <DropdownMenu.Item key={source.locale} onSelect={source.onSelect}>{source.label}</DropdownMenu.Item>)}
          </DropdownMenu.SubMenuContent>
        </DropdownMenu.SubMenu>}
        {Boolean(translateFromLocales?.length) && <DropdownMenu.SubMenu>
          <DropdownMenu.SubMenuTrigger><icons.localization.translation aria-hidden="true" />{t('localization.translateFromLocale')}</DropdownMenu.SubMenuTrigger>
          <DropdownMenu.SubMenuContent>
            {translateFromLocales?.map(source => <DropdownMenu.Item key={source.locale} onSelect={source.onSelect}>{source.label}</DropdownMenu.Item>)}
          </DropdownMenu.SubMenuContent>
        </DropdownMenu.SubMenu>}
        {undo && <DropdownMenu.Item onSelect={undo}><icons.editor.undo aria-hidden="true" />{t(listActions?.undo ? 'editor.fields.array.undo' : 'editor.fields.undoPaste')}</DropdownMenu.Item>}
        {redo && <DropdownMenu.Item onSelect={redo}><icons.editor.redo aria-hidden="true" />{t(listActions?.redo ? 'editor.fields.array.redo' : 'editor.fields.redoPaste')}</DropdownMenu.Item>}
        {onUseDefault && <DropdownMenu.Item onSelect={onUseDefault}><icons.action.restore aria-hidden="true" />{t('editor.fields.useDefault')}</DropdownMenu.Item>}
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
    const viewport = toolbar?.closest<HTMLElement>('[data-scroll-restoration-id="dashboard-main"]')
    const scrollArea = viewport?.closest<HTMLElement>('[data-slot="scroll-area"]')
    const heading = toolbar?.previousElementSibling
    const layout = toolbar?.parentElement
    if (!fullWidthDivider || !toolbar || !viewport || !scrollArea || !heading || !layout) return
    const sync = () => {
      const gap = Number.parseFloat(getComputedStyle(layout).rowGap) || 0
      // Measure the divider in layout coordinates before the sticky toolbar moves.
      const headingEnd = heading.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top + viewport.scrollTop
      const divider = Math.ceil(headingEnd + gap + toolbar.getBoundingClientRect().height)
      scrollArea.style.setProperty('--workspace-scrollbar-top', `${divider}px`)
    }
    const observer = new ResizeObserver(sync)
    observer.observe(toolbar, { box: 'border-box' })
    observer.observe(viewport)
    observer.observe(heading, { box: 'border-box' })
    observer.observe(layout)
    sync()
    return () => {
      observer.disconnect()
      scrollArea.style.removeProperty('--workspace-scrollbar-top')
    }
  }, [fullWidthDivider])
  return <section ref={toolbarRef} aria-label={t('editor.document.toolbar')} className={clx(
    'sticky top-[var(--workspace-header-height,0px)] z-10 min-w-0 border-b py-2',
    fullWidthDivider
      ? 'border-b-transparent bg-background after:pointer-events-none after:absolute after:-bottom-px after:start-[calc((100%-100cqw)/2)] after:w-[calc(100cqw+var(--scroll-area-gutter,0px))] after:border-b after:border-border'
      : 'border-border bg-muted',
    className,
  )}>
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
      {(status || saveState) && <div className="flex min-w-0 flex-wrap items-center gap-2">{status}{saveState}</div>}
      {(tools || primaryAction || overflowAction) && <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
        {tools && <div className="flex flex-wrap items-center justify-end gap-1 empty:hidden">{tools}</div>}
        {(primaryAction || overflowAction) && <div className="flex min-w-0 max-w-full items-center gap-2 sm:gap-3">
          {tools && primaryAction && separatePrimaryAction && <span aria-hidden="true" className="h-5 shrink-0 border-s border-border" />}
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
    aria-label={accessibleName} aria-description={reason} onClick={() => onPublish(scope)}><span className="truncate">{label}</span></Button>
  if (!locales) return primary

  return <ButtonGroup aria-label={t('editor.document.publication')} className="isolate inline-flex min-w-0 max-w-full rounded-md shadow-xs">
    {primary}
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="sm" aria-label={t('publishing.moreActions')} disabled={publishing || !mayPublish}
          className="shrink-0 rounded-s-none border-s border-border px-1.5 shadow-none focus-visible:z-10 disabled:shadow-none">
          <icons.control.caretDown aria-hidden="true" />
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
      className="inline-flex shrink-0 rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <icons.localization.shared className="size-3.5" aria-hidden="true" />
    </span>
  </Tooltip>
}

export function FieldLabel({ id, htmlFor, label, optional, shared }: {
  id?: string
  htmlFor: string
  label: string
  optional?: boolean
  shared?: boolean | undefined
}) {
  return <div className="flex min-w-0 items-center gap-2">
    <ShadcnFieldLabel id={id} htmlFor={htmlFor} optional={optional} className="min-w-0 items-center gap-2 text-sm font-medium text-foreground">
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </ShadcnFieldLabel>
    {shared && <SharedFieldIndicator />}
  </div>
}

export function RequiredFieldText() {
  const { t } = useTranslation('dashboard')
  return <span className="sr-only">{' '}{t('editor.fields.required')}</span>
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
  return <Field aria-labelledby={`${id}-label`} className="py-3" data-invalid={Boolean(error)}>
    <div className="grid min-w-0 gap-1">
      <div className="flex items-center justify-between gap-3">
        <FieldLabel id={`${id}-label`} htmlFor={id} label={label} optional={showOptional && required === false} shared={shared} />
        {(actions || inlineControl) && <div className="flex shrink-0 items-center gap-2">{actions}{inlineControl && children}</div>}
      </div>
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
    </div>
    {!inlineControl && children}
    {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
  </Field>
}

export function DocumentStatus({ status, compact = false }: { status: 'draft' | 'published' | 'modified' | 'missing'; compact?: boolean }) {
  const { t } = useTranslation('dashboard')
  const label = t(`common.status.${status}`)
  const markers = <span aria-hidden="true" className="inline-flex items-center gap-1">
    {(status === 'published' || status === 'modified') && <span className="size-2 rounded-xs bg-success" />}
    {(status === 'draft' || status === 'modified') && <span className="size-2 rounded-xs bg-[#F97316]" />}
  </span>
  if (!compact) return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-normal text-muted-foreground">{status !== 'missing' && markers}{label}</span>

  const description = status === 'modified' ? t('common.status.publishedWithDraft') : label
  return <Tooltip content={description}>
    <span role="img" aria-label={description} className="inline-flex min-h-5 min-w-5 items-center align-middle">
      {status === 'missing' ? <span aria-hidden="true">—</span> : markers}
    </span>
  </Tooltip>
}
