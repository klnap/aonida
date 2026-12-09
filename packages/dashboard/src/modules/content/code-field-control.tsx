import { basicSetup } from 'codemirror'
import { Compartment, EditorState } from '@codemirror/state'
import { syntaxHighlighting } from '@codemirror/language'
import { javascriptLanguage } from '@codemirror/lang-javascript'
import { classHighlighter } from '@lezer/highlight'
import { EditorView } from '@codemirror/view'
import { useEffect, useRef } from 'react'

export function CodeFieldControl({ value, language, disabled, inputProps, inputRef, onChange, onBlur }: {
  value: unknown
  language: 'javascript' | 'json' | 'text' | undefined
  disabled: boolean
  inputProps: { id: string; 'aria-invalid': boolean | undefined; 'aria-required': boolean | undefined; 'aria-describedby': string | undefined }
  inputRef(element: HTMLElement | null): void
  onChange(value: string): void
  onBlur(): void
}) {
  const mount = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | undefined>(undefined)
  const editable = useRef(new Compartment())
  const latest = useRef({ onChange, onBlur })
  latest.current = { onChange, onBlur }
  useEffect(() => {
    const editor = new EditorView({
      parent: mount.current!,
      state: EditorState.create({
        doc: typeof value === 'string' ? value : '',
        extensions: [
          basicSetup,
          editable.current.of(EditorView.editable.of(!disabled)),
          ...(language === 'javascript' || language === 'json' ? [javascriptLanguage, syntaxHighlighting(classHighlighter)] : []),
          EditorView.contentAttributes.of({ id: inputProps.id, 'aria-label': inputProps.id, 'aria-invalid': String(Boolean(inputProps['aria-invalid'])), ...(inputProps['aria-describedby'] ? { 'aria-describedby': inputProps['aria-describedby'] } : {}) }),
          EditorView.updateListener.of(update => { if (update.docChanged) latest.current.onChange(update.state.doc.toString()) }),
        ],
      }),
    })
    view.current = editor
    inputRef(editor.contentDOM)
    const handleBlur = (event: FocusEvent) => { if (!mount.current?.contains(event.relatedTarget as Node | null)) latest.current.onBlur() }
    mount.current!.addEventListener('focusout', handleBlur)
    return () => { mount.current?.removeEventListener('focusout', handleBlur); inputRef(null); view.current = undefined; editor.destroy() }
  }, [])
  useEffect(() => {
    const editor = view.current
    if (editor && editor.state.doc.toString() !== (typeof value === 'string' ? value : '')) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: typeof value === 'string' ? value : '' } })
    }
  }, [value])
  useEffect(() => { view.current?.dispatch({ effects: editable.current.reconfigure(EditorView.editable.of(!disabled)) }) }, [disabled])
  return <div ref={mount} data-editorial-control data-code-field data-language={language ?? 'text'} aria-required={inputProps['aria-required']} />
}
