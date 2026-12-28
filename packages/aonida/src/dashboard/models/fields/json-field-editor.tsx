import { IconButton } from "../../components/ui/button.js"
import { basicSetup } from 'codemirror'
import { historyField } from '@codemirror/commands'
import { json } from '@codemirror/lang-json'
import { syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'
import { EditorState, Compartment } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { setDiagnostics } from '@codemirror/lint'
import { useController, useFormContext } from 'react-hook-form'
import type { FieldValues, Path } from 'react-hook-form'
import { useEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { icons } from '../../components/icons.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Tooltip } from '../../components/ui/tooltip.js'
import { Text } from '../../components/ui/typography.js'
import { message } from '../../i18n/errors.js'
import { formatJsonEditorText, parseJsonEditorText } from './json-editor-utils.js'
import type { JsonEditorDiagnostic } from './json-editor-utils.js'

type InputProps = Pick<ComponentProps<'textarea'>, 'id' | 'aria-invalid' | 'aria-required' | 'aria-describedby'>

export type JsonEditorSession = {
  text?: string
  baseline?: string
  history?: unknown
  edited?: boolean
  wrapped?: boolean
}

function valueIdentity(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined'
}

function initialText(value: unknown): string {
  return value === undefined ? '' : JSON.stringify(value, null, 2)
}

function diagnosticMessage(diagnostic: JsonEditorDiagnostic | undefined, t: TFunction<'dashboard'>) {
  return diagnostic ? t('editor.json.editor.invalidLocation', { line: diagnostic.line, column: diagnostic.column }) : ''
}

export function JsonFieldEditor({ name, label, disabled, expanded, inputProps, session, onExpand }: {
  name: Path<FieldValues>
  label: string
  disabled: boolean
  expanded: boolean
  inputProps: InputProps
  session: JsonEditorSession
  onExpand(): void
}) {
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const { control, getFieldState, setError, clearErrors } = useFormContext<FieldValues>()
  const { field } = useController({ control, name })
  const identity = valueIdentity(field.value)
  const reusePending = session.baseline === identity && session.text !== undefined
  const startingText = reusePending ? session.text! : initialText(field.value)
  const [text, setText] = useState(startingText)
  const [parsed, setParsed] = useState(() => parseJsonEditorText(startingText))
  const [wrapped, setWrapped] = useState(() => session.wrapped ?? false)
  const [syntaxError, setSyntaxError] = useState<JsonEditorDiagnostic>()
  const edited = session.edited === true
  const diagnostic = edited && !parsed.ok ? syntaxError ?? parsed.diagnostic : undefined
  const viewRef = useRef<EditorView | null>(null)
  const applyingExternal = useRef(false)
  const editorRef = useRef<HTMLDivElement>(null)
  const sessionRef = useRef(session)
  const compartments = useRef<{ editing?: Compartment; wrapping?: Compartment; attributes?: Compartment; theme?: Compartment }>({})
  const latest = useRef({ onChange: (source: string, result: ReturnType<typeof parseJsonEditorText>) => undefined as void, diagnostic, disabled, wrapped, inputProps })
  latest.current = {
    onChange: (source, result) => {
      sessionRef.current.text = source
      sessionRef.current.edited = true
      setText(source)
      setParsed(result)
      if (!result.ok) {
        setError(name, { type: 'parse', message: t('validation.invalidJson') })
        return
      }
      sessionRef.current.baseline = valueIdentity(result.value)
      field.onChange(result.value)
      if (getFieldState(name).error?.type === 'parse') clearErrors(name)
    },
    diagnostic,
    disabled,
    wrapped,
    inputProps,
  }

  useEffect(() => {
    const currentIdentity = valueIdentity(field.value)
    if (session.baseline === undefined) {
      session.baseline = currentIdentity
      session.text ??= initialText(field.value)
      return
    }
    if (session.baseline === currentIdentity) return
    const next = initialText(field.value)
    session.baseline = currentIdentity
    session.text = next
    session.history = undefined
    session.edited = false
    setText(next)
    setParsed(parseJsonEditorText(next))
  }, [field.value, session])

  useEffect(() => {
    const mount = editorRef.current
    if (!mount) return
    const editing = new Compartment()
    const wrapping = new Compartment()
    const attributes = new Compartment()
    const theme = new Compartment()
    compartments.current = { editing, wrapping, attributes, theme }
    const root = mount.closest<HTMLElement>('.dashboard-theme-root') ?? mount.ownerDocument.documentElement
    const isDark = () => root.dataset.mode === 'dark' || root.classList.contains('dark')
    const dark = isDark()
    const extensions = [
      basicSetup,
      json(),
      syntaxHighlighting(classHighlighter),
      editing.of([EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled)]),
      wrapping.of(wrapped ? EditorView.lineWrapping : []),
      attributes.of(EditorView.contentAttributes.of(contentAttributes(label, inputProps, disabled, diagnostic))),
      theme.of(EditorView.darkTheme.of(dark)),
      EditorView.updateListener.of(update => {
        if (update.docChanged && !applyingExternal.current) {
          const source = update.state.doc.toString()
          const result = parseJsonEditorText(source)
          setSyntaxError(result.ok ? undefined : syntaxDiagnostic(update.state))
          latest.current.onChange(source, result)
        }
      }),
    ]
    let state: EditorState | undefined
    if (session.history && session.text === text) {
      try { state = EditorState.fromJSON(session.history, { extensions }, { history: historyField }) }
      catch { /* Start from the preserved text when a history snapshot cannot be restored. */ }
    }
    const view = new EditorView({ parent: mount, state: state ?? EditorState.create({ doc: text, extensions }) })
    field.ref(view.contentDOM)
    viewRef.current = view
    if (!parsed.ok) setSyntaxError(syntaxDiagnostic(view.state))
    applyDiagnostic(view, diagnostic, t('editor.json.editor.invalidLocation', { line: diagnostic?.line, column: diagnostic?.column }))

    let previousDark = dark
    const observer = new MutationObserver(() => {
      const currentDark = isDark()
      if (currentDark === previousDark) return
      previousDark = currentDark
      view.dispatch({ effects: theme.reconfigure(EditorView.darkTheme.of(currentDark)) })
    })
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-mode'] })
    return () => {
      observer.disconnect()
      session.history = view.state.toJSON({ history: historyField })
      viewRef.current = null
      compartments.current = {}
      field.ref(null)
      view.destroy()
    }
  // The CodeMirror state is retained across the inline/focused field remount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view || view.state.doc.toString() === text) return
    applyingExternal.current = true
    try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }) }
    finally { applyingExternal.current = false }
  }, [text])

  useEffect(() => {
    const view = viewRef.current
    const compartment = compartments.current.editing
    if (view && compartment) view.dispatch({ effects: compartment.reconfigure([EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled)]) })
  }, [disabled])

  useEffect(() => {
    const view = viewRef.current
    const compartment = compartments.current.wrapping
    if (view && compartment) view.dispatch({ effects: compartment.reconfigure(wrapped ? EditorView.lineWrapping : []) })
  }, [wrapped])

  useEffect(() => {
    const view = viewRef.current
    const compartment = compartments.current.attributes
    if (view && compartment) view.dispatch({ effects: compartment.reconfigure(EditorView.contentAttributes.of(contentAttributes(label, inputProps, disabled, diagnostic))) })
  }, [disabled, diagnostic?.position, diagnostic?.line, diagnostic?.column,
    inputProps['aria-invalid'], inputProps['aria-required'], inputProps['aria-describedby'], inputProps.id, label])

  useEffect(() => {
    const view = viewRef.current
    if (view) applyDiagnostic(view, diagnostic, diagnosticMessage(diagnostic, t))
  }, [diagnostic?.position, diagnostic?.line, diagnostic?.column, t])

  const updateText = (next: string) => {
    const view = viewRef.current
    if (!view) {
      latest.current.onChange(next, parseJsonEditorText(next))
      return
    }
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } })
  }
  const format = (indentation: number | null) => {
    if (disabled) return
    const next = formatJsonEditorText(text, indentation)
    if (next !== undefined && next !== text) updateText(next)
  }
  const copy = async () => {
    const copyText = async () => {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(viewRef.current?.state.doc.toString() ?? text)
    }
    try {
      await copyText()
      toast.success(message('editor.json.copied'))
    } catch {
      toast.error(message('editor.json.copyFailed'), { contextAction: {
        label: message('common.actions.retry'), run: copyText,
        success: message('editor.json.copied'), error: message('editor.json.copyFailed'),
      } })
    }
  }

  return <div className="grid min-w-0 gap-2">
    <div role="toolbar" aria-label={t('editor.json.editor.toolbar')} className="flex min-w-0 items-center gap-1">
      <Tooltip content={t('editor.json.copy')}><IconButton type="button" size="small" variant="ghost" aria-label={t('editor.json.copy')} onClick={() => void copy()}>
        <icons.action.copy aria-hidden="true" />
      </IconButton></Tooltip>
      <DropdownMenu>
        <Tooltip content={t('editor.json.editor.actions')}><DropdownMenu.Trigger asChild>
          <IconButton type="button" size="small" variant="ghost" aria-label={t('editor.json.editor.actions')}><icons.control.menu aria-hidden="true" /></IconButton>
        </DropdownMenu.Trigger></Tooltip>
        <DropdownMenu.Content align="start">
          <DropdownMenu.Item disabled={disabled || !parsed.ok} onSelect={() => format(2)}>{t('editor.json.editor.format')}</DropdownMenu.Item>
          <DropdownMenu.Item disabled={disabled || !parsed.ok} onSelect={() => format(null)}>{t('editor.json.editor.minify')}</DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.CheckboxItem checked={wrapped} onCheckedChange={next => {
            setWrapped(next)
            session.wrapped = next
          }}>{t('editor.json.editor.wrap')}</DropdownMenu.CheckboxItem>
        </DropdownMenu.Content>
      </DropdownMenu>
      <Tooltip content={t('editor.json.editor.expand')}><IconButton type="button" size="small" variant="ghost" aria-label={t('editor.json.editor.expand')} onClick={onExpand}>
        <icons.control.expand aria-hidden="true" />
      </IconButton></Tooltip>
    </div>
    <div className={`min-w-0 overflow-hidden rounded-lg border border-ui-border-base bg-ui-bg-subtle ${expanded ? 'h-[min(70vh,900px)] min-h-80' : 'h-64 min-h-40'}`}>
      <div ref={editorRef} dir="ltr" className="h-full min-h-0 min-w-0
        [&_.cm-editor]:h-full [&_.cm-editor]:min-w-0 [&_.cm-editor]:bg-ui-bg-subtle [&_.cm-editor]:text-ui-fg-base [&_.cm-editor]:text-[13px]
        [&_.cm-editor.cm-focused]:outline-none [&_.cm-scroller]:font-['Roboto_Mono',monospace] [&_.cm-scroller]:leading-[1.65] [&_.cm-scroller]:overscroll-contain
        [&_.cm-content]:py-3 [&_.cm-content]:caret-ui-fg-base [&_.cm-line]:ps-2 [&_.cm-line]:pe-4
        [&_.cm-gutters]:border-transparent [&_.cm-gutters]:bg-transparent [&_.cm-gutters]:text-ui-fg-subtle
        [&_.cm-activeLine]:bg-transparent [&_.cm-activeLineGutter]:bg-transparent [&_.cm-focused_.cm-activeLine]:bg-ui-fg-base/5
        [&_.cm-focused_.cm-activeLineGutter]:text-ui-fg-base [&_.cm-cursor]:border-s-ui-fg-base
        [&_.cm-selectionBackground]:bg-ui-bg-interactive/10 [&_.cm-focused_.cm-selectionBackground]:bg-ui-bg-interactive/20
        [&_.tok-string]:text-ui-tag-green-text [&_.tok-number]:text-ui-tag-orange-text [&_.tok-bool]:text-ui-fg-interactive [&_.tok-propertyName]:text-ui-fg-base
        [&_.tok-null]:text-ui-fg-subtle [&_.tok-invalid]:text-ui-fg-error [&_.cm-diagnostic-error]:border-s-ui-fg-error [&_.cm-lintPoint-error:after]:border-b-ui-fg-error" />
    </div>
    {diagnostic && <Text id={`${inputProps.id}-json-error`} size="xsmall" role="alert" className="text-ui-fg-error">
      {diagnosticMessage(diagnostic, t)}
    </Text>}
  </div>
}

function contentAttributes(label: string, inputProps: InputProps, disabled: boolean, diagnostic: JsonEditorDiagnostic | undefined): Record<string, string> {
  return {
    role: 'textbox',
    'aria-multiline': 'true',
    'aria-label': label,
    ...(inputProps.id ? { id: inputProps.id } : {}),
    ...(inputProps['aria-describedby'] ? { 'aria-describedby': [inputProps['aria-describedby'], diagnostic ? `${inputProps.id}-json-error` : undefined].filter(Boolean).join(' ') } : diagnostic ? { 'aria-describedby': `${inputProps.id}-json-error` } : {}),
    ...(inputProps['aria-invalid'] || diagnostic ? { 'aria-invalid': 'true' } : {}),
    ...(inputProps['aria-required'] ? { 'aria-required': 'true' } : {}),
    ...(disabled ? { 'aria-readonly': 'true', 'aria-disabled': 'true' } : {}),
  }
}

function applyDiagnostic(view: EditorView, diagnostic: JsonEditorDiagnostic | undefined, text: string) {
  const position = Math.min(diagnostic?.position ?? 0, view.state.doc.length)
  view.dispatch(setDiagnostics(view.state, diagnostic ? [{
    from: position,
    to: Math.min(position + 1, view.state.doc.length),
    severity: 'error',
    message: text,
  }] : []))
}

function syntaxDiagnostic(state: EditorState): JsonEditorDiagnostic | undefined {
  let position: number | undefined
  syntaxTree(state).iterate({ enter: node => {
    if (node.type.isError) {
      position = node.from
      return false
    }
    return undefined
  } })
  if (position === undefined) return undefined
  const line = state.doc.lineAt(position)
  return { position, line: line.number, column: position - line.from + 1 }
}
