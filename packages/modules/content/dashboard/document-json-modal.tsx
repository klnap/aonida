import { Icon, Button, IconButton, Heading, FocusModal } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import type { DashboardDocument } from 'aonida/contracts/dashboard'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'
import { message } from 'aonida/dashboard/i18n/errors.js'

const jsonRowClass = 'group/json-row relative flex items-center gap-1.5 rounded-sm'
const jsonRowHover = 'hover:bg-ui-bg-base-hover/60'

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
          <Heading level="h2">{t('editor.json.title')}{value && <span className="text-ui-fg-subtle"> · {t('editor.json.keys', { count: Object.keys(value).length })}</span>}</Heading>
        </FocusModal.Title>
        <FocusModal.Description className="sr-only">{t('editor.json.saved')}</FocusModal.Description>
      </FocusModal.Header>
      <FocusModal.Body scrollArea={false} dir="ltr" className="flex min-h-0 flex-col overflow-hidden bg-ui-bg-base text-ui-fg-base">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain scrollbar-gutter-stable bg-ui-bg-subtle p-3.5 font-mono text-[13px] leading-5">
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
    const color = value === null ? 'text-ui-fg-error' : typeof value === 'string' ? 'text-ui-tag-green-text' : 'text-ui-tag-orange-text'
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
  const summary = <>{label}<span className="text-ui-fg-subtle">{start}{!open && <>{entries.length > 0 && '…'}{end}</>} {t(`editor.json.${countKind}`, { count: entries.length })}</span></>

  const highlightBranch = open && !expanded && entries.length > 0
  return <div className={highlightBranch ? 'rounded-sm has-[>[data-json-row]:hover]:bg-ui-bg-base-hover/60' : undefined}>
    <div data-json-row className={`${jsonRowClass} ${highlightBranch ? '' : jsonRowHover}`}>
      {expanded ? <span className="w-[18px] shrink-0" aria-hidden /> : <CopyJson value={value} name={name} />}
      {entries.length ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="relative cursor-pointer rounded-sm ps-3 text-start focus-visible:outline-2 focus-visible:outline-ui-border-interactive">
        <Icon icon={icons.control.caretDown} size={12} className={`absolute start-0 top-1/2 -translate-y-1/2 text-ui-fg-subtle ${open ? '' : '-rotate-90'}`} />
        {summary}
      </button> : <span className="ps-3">{summary}</span>}
    </div>
    {open && entries.length > 0 && <>
      <div className="ms-[30px] border-s border-ui-border-base ps-1.5">
        {entries.map(([key, item]) => <JsonValue key={key} name={array ? undefined : key} value={item} />)}
      </div>
      <div className="ps-9 text-ui-fg-subtle">{end}</div>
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
    </Button> : <IconButton type="button" size="small" variant="ghost" aria-label={label} title={label}
      className={`size-[18px] shrink-0 p-0 hover:bg-ui-bg-base-hover hover:text-ui-fg-base [@media(hover:hover)]:opacity-0 group-hover/json-row:opacity-100 focus-visible:opacity-100 ${copied ? 'text-ui-fg-base' : 'text-ui-fg-subtle'}`}
      onClick={() => void copy()}>
      <Icon icon={Glyph} />
    </IconButton>}
    <span className="sr-only" role="status">{copied ? copiedLabel : ''}</span>
  </>
}
