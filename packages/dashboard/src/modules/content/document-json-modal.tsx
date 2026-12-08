import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Heading } from '../../components/ui/typography.js'
import { useEffect, useState } from 'react'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { useTranslation } from 'react-i18next'
import type { LocalizationWorkspace } from '@aonida/backend/browser'
import type { DashboardDocument } from '@aonida/backend/dashboard-contract'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message } from '../../i18n/errors.js'

const jsonRowClass = 'group/json-row relative flex items-center gap-1.5 rounded-sm'
const jsonRowHover = 'hover:bg-accent/60'

export function DocumentJsonModal({ document, workspace, onClose, onCloseAutoFocus }: {
  document: DashboardDocument | null | undefined
  workspace: LocalizationWorkspace | undefined
  onClose(): void
  onCloseAutoFocus(event: Event): void
}) {
  const { t } = useTranslation('dashboard')
  const value = workspace ? {
    id: workspace.id,
    ...(workspace.version === undefined ? {} : { version: workspace.version }),
    shared: workspace.shared,
    locales: Object.fromEntries(workspace.locales.map(({ locale, values }) => [locale, values])),
  } : document

  return <FocusModal open onOpenChange={open => { if (!open) onClose() }}>
    <FocusModal.Content onCloseAutoFocus={onCloseAutoFocus}>
      <FocusModal.Header>
        <FocusModal.Title asChild>
          <Heading level="h2">{t('editor.json.title')}{value && <span className="text-muted-foreground"> · {t('editor.json.keys', { count: Object.keys(value).length })}</span>}</Heading>
        </FocusModal.Title>
        <FocusModal.Description className="sr-only">{t('editor.json.saved')}</FocusModal.Description>
      </FocusModal.Header>
      <FocusModal.Body scrollArea={false} dir="ltr" className="flex min-h-0 flex-col overflow-hidden bg-background text-foreground">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain scrollbar-gutter-stable bg-muted p-3.5 font-mono text-[13px] leading-5">
          <div className="w-max min-w-full whitespace-pre">
            <JsonValue value={value ?? null} expanded />
          </div>
        </div>
      </FocusModal.Body>
      <FocusModal.Footer className="shrink-0">
        <CopyJson value={value ?? null} all />
      </FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}

function JsonValue({ value, name, expanded = false }: { value: unknown; name?: string | undefined; expanded?: boolean }) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(expanded)
  const label = name === undefined ? null : <>{/^[\w$-]+$/.test(name) ? name : JSON.stringify(name)}: </>
  if (value === null || typeof value !== 'object') {
    const color = value === null ? 'text-destructive' : typeof value === 'string' ? 'text-success' : 'text-warning'
    return <div className={`${jsonRowClass} ${jsonRowHover}`}>
      {expanded ? <span className="w-[18px] shrink-0" aria-hidden /> : <CopyJson value={value} name={name} />}
      <span className="ps-3">{label}<span className={color}>{JSON.stringify(value)}</span></span>
    </div>
  }

  const array = Array.isArray(value)
  const start = array ? '[' : '{'
  const end = array ? ']' : '}'
  const entries = Object.entries(value)
  const countKind = array ? 'items' : 'keys'
  const summary = <>{label}<span className="text-muted-foreground">{start}{!open && <>{entries.length > 0 && '…'}{end}</>} {t(`editor.json.${countKind}`, { count: entries.length })}</span></>

  const highlightBranch = open && !expanded && entries.length > 0
  return <div className={highlightBranch ? 'rounded-sm has-[>[data-json-row]:hover]:bg-accent/60' : undefined}>
    <div data-json-row className={`${jsonRowClass} ${highlightBranch ? '' : jsonRowHover}`}>
      {expanded ? <span className="w-[18px] shrink-0" aria-hidden /> : <CopyJson value={value} name={name} />}
      {entries.length ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="relative cursor-pointer rounded-sm ps-3 text-start focus-visible:outline-2 focus-visible:outline-ring">
        <Icon icon={icons.control.caretDown} size={12} className={`absolute start-0 top-1/2 -translate-y-1/2 text-muted-foreground ${open ? '' : '-rotate-90'}`} />
        {summary}
      </button> : <span className="ps-3">{summary}</span>}
    </div>
    {open && entries.length > 0 && <>
      <div className="ms-[30px] border-s border-border ps-1.5">
        {entries.map(([key, item]) => <JsonValue key={key} name={array ? undefined : key} value={item} />)}
      </div>
      <div className="ps-9 text-muted-foreground">{end}</div>
    </>}
  </div>
}

function CopyJson({ value, name, all = false }: { value: unknown; name?: string | undefined; all?: boolean }) {
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const [copied, setCopied] = useState(false)
  const label = all ? t('editor.json.copyAll')
    : name === undefined ? t('editor.json.copy')
      : t('editor.json.copyValue', { name })
  const copiedLabel = t('editor.json.copied')
  const Glyph = copied ? icons.control.selected : icons.action.copy

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(!all && typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '')
      setCopied(true)
    } catch {
      setCopied(false)
      toast.error(message('editor.json.copyFailed'))
    }
  }

  return <>
    {all ? <Button type="button" size="sm" variant="secondary" onClick={() => void copy()}>
      <Icon icon={Glyph} />{copied ? copiedLabel : label}
    </Button> : <IconButton type="button" size="icon-sm" variant="ghost" aria-label={label} title={label}
      className={`size-[18px] shrink-0 p-0 hover:bg-accent hover:text-foreground [@media(hover:hover)]:opacity-0 group-hover/json-row:opacity-100 focus-visible:opacity-100 ${copied ? 'text-foreground' : 'text-muted-foreground'}`}
      onClick={() => void copy()}>
      <Icon icon={Glyph} />
    </IconButton>}
    <span className="sr-only" role="status">{copied ? copiedLabel : ''}</span>
  </>
}
