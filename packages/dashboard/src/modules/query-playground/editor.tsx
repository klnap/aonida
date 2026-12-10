import { basicSetup } from 'codemirror'
import { closeHoverTooltips, Decoration, EditorView, hasHoverTooltips, repositionTooltips, runScopeHandlers, tooltips, ViewPlugin } from '@codemirror/view'
import type { ViewUpdate } from '@codemirror/view'
import { EditorState, Compartment } from '@codemirror/state'
import { syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'
import { historyField } from '@codemirror/commands'
import { javascriptLanguage } from '@codemirror/lang-javascript'
import { autocompletion, completionStatus, closeCompletion } from '@codemirror/autocomplete'
import type { CompletionContext } from '@codemirror/autocomplete'
import { setDiagnostics } from '@codemirror/lint'
import { useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { bytes, variableNames } from './syntax.js'
import type { PublicQueryField, PublicQuerySchema } from '@aonida/runtime/browser'

const phrases = {
  Find: 'find', Replace: 'replaceField', next: 'next', previous: 'previous', all: 'all',
  'match case': 'matchCase', regexp: 'regex', 'by word': 'byWord', replace: 'replace', 'replace all': 'replaceAll',
  close: 'close', 'Go to line': 'goToLine', go: 'go', 'current match': 'currentMatch', 'on line': 'onLine',
  'replaced match on line $': 'replacedOne', 'replaced $ matches': 'replacedMany',
  Completions: 'completions', Diagnostics: 'diagnostics', 'No diagnostics': 'noDiagnostics',
  'Control character': 'controlCharacter', unfold: 'unfold', 'folded code': 'foldedCode', to: 'to',
} as const

const indentGuide = Decoration.mark({ class: 'cm-query-indent' })

function visibleIndentGuides(view: EditorView) {
  const ranges = []
  let previousLine = -1
  for (const { from, to } of view.visibleRanges) {
    for (let position = from; position <= to;) {
      const line = view.state.doc.lineAt(position)
      position = line.to + 1
      if (line.from === previousLine) continue
      previousLine = line.from
      const indent = /^[ \t]+/.exec(line.text)?.[0]
      if (indent) ranges.push(indentGuide.range(line.from, line.from + indent.length))
    }
  }
  return Decoration.set(ranges)
}

const indentationGuides = ViewPlugin.define(view => ({
  decorations: visibleIndentGuides(view),
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged) this.decorations = visibleIndentGuides(update.view)
  },
}), { decorations: plugin => plugin.decorations })

export interface EditorPosition { anchor: number; head: number; top: number; left: number }

export function dismissEditorPopup(element: Element, event?: KeyboardEvent): boolean {
  const editor = element.closest<HTMLElement>('.cm-editor')
  const view = editor && EditorView.findFromDOM(editor)
  if (!view) return false
  if (completionStatus(view.state)) return closeCompletion(view)
  if (hasHoverTooltips(view.state)) {
    view.dispatch({ effects: closeHoverTooltips })
    return true
  }
  return event ? runScopeHandlers(view, event, element.closest('.cm-search') ? 'search-panel' : 'editor') : false
}

function complete(context: CompletionContext, schema: PublicQuerySchema, variables: string) {
  const part = context.matchBefore(/['"]?[\w$.-]*/)
  if (!part || part.from === part.to && !context.explicit) return null
  const quote = /^['"]/.test(part.text)
  const tree = syntaxTree(context.state)
  let node = tree.resolveInner(context.pos, -1)
  const properties: string[] = []
  let model: PublicQuerySchema['models'][number] | undefined
  for (;;) {
    if (node.name === 'Property') {
      const key = node.firstChild
      if (key && key.to < context.pos) properties.unshift(context.state.sliceDoc(key.from, key.to).replace(/^['"]|['"]$/g, ''))
    }
    if (!model && (node.name === 'ObjectExpression' || node.name === 'Block')) {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        const match = /^(?:['"]?)(collection|singleton)['"]?\s*:\s*(['"])([\w-]+)\2/.exec(context.state.sliceDoc(child.from, child.to))
        if (match) { model = schema.models.find(item => item.id === match[3] && item.singleton === (match[1] === 'singleton')); break }
      }
    }
    if (!node.parent) break
    node = node.parent
  }
  // Recover the resource name while the query is syntactically incomplete.
  if (!model) {
    const match = /\b(collection|singleton)\s*:\s*(['"])([\w-]+)\2/.exec(context.state.doc.toString())
    if (match) model = schema.models.find(item => item.id === match[3] && item.singleton === (match[1] === 'singleton'))
  }
  const last = properties.at(-1)
  const kind = properties.findIndex(name => ['select', 'where', '$where'].includes(name))
  const filter = kind >= 0 && properties.slice(kind).some(name => name === 'where' || name === '$where')
  let fields = model?.fields ?? []
  let field: PublicQueryField | undefined
  for (const name of kind < 0 ? [] : properties.slice(kind + 1)) {
    if (['some', 'none', 'every', 'and', 'or', 'not', '$on', '$where', '$sort'].includes(name)) continue
    const block = field?.blocks?.find(block => block.id === name)
    if (block) { fields = block.fields; field = undefined; continue }
    field = fields.find(item => item.name === name)
    fields = field?.relationTo ? schema.models.find(item => item.id === field?.relationTo)?.fields ?? [] : field?.fields ?? []
  }
  let names: string[] = []
  let values = false
  if (last === 'operation') { names = ['find', 'findOne', 'findById', 'singleton', 'count']; values = true }
  else if (last === 'collection' || last === 'singleton') { names = schema.models.filter(item => item.singleton === (last === 'singleton')).map(item => item.id); values = true }
  else if (last === 'locale') { names = [...schema.locales]; values = true }
  else if (last === 'mode') { names = schema.cursor ? ['page', 'cursor'] : ['page']; values = true }
  else if (last === 'sort' || last === '$sort') {
    names = fields.flatMap(function sorts(field: PublicQueryField): string[] {
      return field.fields && field.type === 'group' ? field.fields.flatMap(sorts).map(child => field.name + '.' + child) : field.sort ? [field.name] : []
    }).flatMap(field => [field, '-' + field])
    values = true
  } else if (kind >= 0) {
    if (filter && field && !fields.length) names = [...field.filter]
    else if (!filter && field?.toc) names = ['toc']
    else names = [...fields.filter(item => !filter || item.filterable).map(item => item.name), ...(!field || field.relationTo ? ['id'] : []),
      ...(filter ? ['and', 'or', 'not'] : []), ...(filter && (field?.hasMany || field?.type === 'array') ? ['some', 'none', 'every'] : []),
      ...(!filter && field?.hasMany ? ['$where', '$sort', '$limit'] : []), ...(!filter && field?.blocks ? ['$on', ...field.blocks.map(block => block.id)] : []),
      ...(!filter ? field?.media ?? [] : [])]
  } else if (properties.includes('pagination')) names = ['mode', 'page', 'limit', 'includeTotal', 'after']
  else names = ['operation', 'collection', 'singleton', 'id', 'locale', 'draft', 'select', 'where', 'sort', 'pagination', 'queries', ...(model?.search ? ['search'] : [])]
  if (part.text.startsWith('$') && /:\s*\$[\w]*$/.test(context.state.doc.sliceString(0, context.pos))) {
    names = variableNames(variables).map(name => '$' + name)
    values = false
  }
  const next = context.state.sliceDoc(part.to, part.to + 1)
  return { from: part.from, ...(values && quote && next === part.text[0] ? { to: part.to + 1 } : {}), options: [...new Set(names)].map(label => ({
    label: values && quote ? JSON.stringify(label) : label,
    apply: values ? JSON.stringify(label) : label,
    type: values ? 'constant' : 'property',
  })) }
}

export function QueryEditor({ source, label, schema, variables, position, change, diagnostic, maxBytes, history, saveHistory, wrapped, visible = true, tooltipParent }: {
  maxBytes: number; history?: unknown; saveHistory?: (state: unknown) => void;
  source: string; label: string; schema?: PublicQuerySchema | undefined; variables: string
  position?: EditorPosition | undefined
  change(source: string, position: EditorPosition): void
  diagnostic?: { position: number; message: string } | undefined
  wrapped: boolean
  visible?: boolean
  tooltipParent: RefObject<HTMLDivElement | null>
}) {
  const { t } = useTranslation('dashboard')
  const localized = useMemo(() => Object.fromEntries(Object.entries(phrases).map(([phrase, key]) => [phrase, t(`developer.queryPlayground.editor.${key}`)])), [t])
  const mount = useRef<HTMLDivElement>(null)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const scroll = useRef({ top: position?.top ?? 0, left: position?.left ?? 0 })
  const save = useRef(saveHistory)
  save.current = saveHistory
  const view = useRef<EditorView | undefined>(undefined)
  const latest = useRef({ source, schema, variables, change, position })
  latest.current = { source, schema, variables, change, position }
  const labels = useRef(new Compartment())
  const wrapping = useRef(new Compartment())
  const mode = useRef(new Compartment())
  const labelsExtension = () => [EditorState.phrases.of(localized), EditorView.contentAttributes.of({ 'aria-label': label })]
  useEffect(() => {
    const initial = latest.current
    const saved = initial.position
    const notify = (editor: EditorView) => {
      const { anchor, head } = editor.state.selection.main
      if (visibleRef.current) scroll.current = { top: editor.scrollDOM.scrollTop, left: editor.scrollDOM.scrollLeft }
      latest.current.change(editor.state.doc.toString(), { anchor, head, ...scroll.current })
    }
    const root = mount.current!.ownerDocument.documentElement
    const parent = tooltipParent.current
    const dark = () => root.classList.contains('dark')
    const extensions = [
      basicSetup, indentationGuides, javascriptLanguage.configure({ top: 'SingleExpression' }), syntaxHighlighting(classHighlighter),
      wrapping.current.of(wrapped ? EditorView.lineWrapping : []), mode.current.of(EditorView.darkTheme.of(dark())),
      ...(parent ? [tooltips({ parent, position: 'absolute', tooltipSpace: () => parent.getBoundingClientRect() })] : []),
      labels.current.of(labelsExtension()),
      autocompletion({ override: [context => latest.current.schema ? complete(context, latest.current.schema, latest.current.variables) : null] }),
      EditorState.transactionFilter.of(transaction => transaction.docChanged && bytes(transaction.newDoc.toString()) > maxBytes ? [] : transaction),
      EditorView.updateListener.of(update => { if (update.docChanged || update.selectionSet) notify(update.view) }),
      EditorView.domEventHandlers({
        scroll: (_event, target) => { if (visibleRef.current && !target.dom.closest('[data-query-resizing]')) notify(target); return false },
      }),
    ]
    const config = {
      doc: initial.source, extensions,
      ...(saved ? { selection: { anchor: Math.min(initial.source.length, saved.anchor), head: Math.min(initial.source.length, saved.head) } } : {}),
    }
    let state: EditorState | undefined
    if (history && typeof history === 'object' && 'doc' in history && history.doc === initial.source) {
      try { state = EditorState.fromJSON(history, { extensions }, { history: historyField }) } catch { /* Restore selection without incompatible history. */ }
    }
    const editor = new EditorView({ parent: mount.current!, state: state ?? EditorState.create(config) })
    view.current = editor
    let previousMode = dark()
    const observer = new MutationObserver(() => {
      const current = dark()
      if (current !== previousMode) {
        previousMode = current
        editor.dispatch({ effects: mode.current.reconfigure(EditorView.darkTheme.of(current)) })
      }
    })
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => {
      observer.disconnect()
      save.current?.(editor.state.toJSON({ history: historyField }))
      view.current = undefined
      editor.destroy()
    }
  // The workspace keys the editor by working copy identity.
  }, [])
  useEffect(() => {
    const editor = view.current
    if (editor && editor.state.doc.toString() !== source) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: source } })
  }, [source])
  useEffect(() => { view.current?.dispatch({ effects: labels.current.reconfigure(labelsExtension()) }) }, [label, localized])
  useEffect(() => { view.current?.dispatch({ effects: wrapping.current.reconfigure(wrapped ? EditorView.lineWrapping : []) }) }, [wrapped])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    if (!visible) { dismissEditorPopup(editor.dom); return }
    // CodeMirror measures the newly visible viewport before applying the restored scroll.
    const saved = scroll.current
    editor.requestMeasure({
      read: () => saved,
      write: ({ top, left }, target) => { target.scrollDOM.scrollTop = top; target.scrollDOM.scrollLeft = left },
    })
    repositionTooltips(editor)
  }, [visible])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const position = Math.min(diagnostic?.position ?? 0, editor.state.doc.length)
    editor.dispatch(setDiagnostics(editor.state, diagnostic ? [{ from: position, to: Math.min(position + 1, editor.state.doc.length), severity: 'error', message: diagnostic.message }] : []))
  }, [diagnostic?.position, diagnostic?.message])
  return <div dir="ltr" ref={mount} className="h-full min-h-0 min-w-0
    [&_.cm-editor]:h-full [&_.cm-editor]:min-w-0 [&_.cm-editor]:bg-muted [&_.cm-editor]:text-foreground [&_.cm-editor]:text-[13px]
    [&_.cm-editor.cm-focused]:outline-none
    [&_.cm-scroller]:font-['Roboto_Mono',monospace] [&_.cm-scroller]:leading-[1.65] [&_.cm-scroller]:overscroll-contain
    [&_.cm-content]:py-3 [&_.cm-content]:caret-foreground [&_.cm-line]:ps-2 [&_.cm-line]:pe-4
    [&_.cm-query-indent]:bg-[repeating-linear-gradient(to_right,var(--border)_0_1px,transparent_1px_2ch)]
    [&_.cm-editor_.cm-gutters]:border-transparent [&_.cm-editor_.cm-gutters]:bg-transparent [&_.cm-editor_.cm-gutters]:text-muted-foreground
    [&_.cm-editor_.cm-activeLine]:bg-transparent [&_.cm-editor_.cm-activeLineGutter]:bg-transparent
    [&_.cm-focused_.cm-activeLine]:bg-foreground/5 [&_.cm-focused_.cm-activeLineGutter]:text-foreground
    [&_.cm-editor_.cm-cursor]:border-s-foreground [&_.cm-editor_.cm-dropCursor]:border-s-foreground
    [&_.cm-editor_.cm-selectionBackground]:bg-interactive/10 [&_.cm-focused>.cm-scroller>.cm-selectionLayer_.cm-selectionBackground]:bg-interactive/20 [&_.cm-content_::selection]:bg-interactive/20
    [&_.cm-focused_.cm-matchingBracket]:bg-accent [&_.cm-focused_.cm-matchingBracket]:outline [&_.cm-focused_.cm-matchingBracket]:outline-1 [&_.cm-focused_.cm-matchingBracket]:outline-ring
    [&_.cm-focused_.cm-nonmatchingBracket]:bg-accent [&_.cm-focused_.cm-nonmatchingBracket]:outline [&_.cm-focused_.cm-nonmatchingBracket]:outline-1 [&_.cm-focused_.cm-nonmatchingBracket]:outline-destructive
    [&_.cm-editor:not(.cm-focused)_.cm-matchingBracket]:bg-transparent [&_.cm-editor:not(.cm-focused)_.cm-matchingBracket]:outline-none
    [&_.cm-editor:not(.cm-focused)_.cm-nonmatchingBracket]:bg-transparent [&_.cm-editor:not(.cm-focused)_.cm-nonmatchingBracket]:outline-none
    [&_.cm-foldPlaceholder]:border-border [&_.cm-foldPlaceholder]:bg-muted [&_.cm-foldPlaceholder]:text-muted-foreground
    [&_.cm-editor_.cm-specialChar]:text-destructive [&_.cm-diagnostic-error]:border-s-destructive [&_.cm-lintRange-error]:bg-none [&_.cm-lintRange-error]:underline [&_.cm-lintRange-error]:decoration-wavy [&_.cm-lintRange-error]:decoration-destructive [&_.cm-lintPoint-error:after]:border-b-destructive
    [&_.cm-editor_.cm-panels]:border-border [&_.cm-editor_.cm-panels]:bg-muted [&_.cm-editor_.cm-panels]:text-foreground
    [&_.cm-editor_.cm-textfield]:rounded-sm [&_.cm-editor_.cm-textfield]:border [&_.cm-editor_.cm-textfield]:border-border [&_.cm-editor_.cm-textfield]:bg-background [&_.cm-editor_.cm-textfield]:text-foreground
    [&_.cm-editor_.cm-button]:rounded-sm [&_.cm-editor_.cm-button]:border [&_.cm-editor_.cm-button]:border-border [&_.cm-editor_.cm-button]:bg-background [&_.cm-editor_.cm-button]:bg-none [&_.cm-editor_.cm-button]:text-foreground
    [&_.cm-editor_.cm-searchMatch]:bg-muted [&_.cm-editor_.cm-selectionMatch]:bg-muted [&_.cm-editor_.cm-searchMatch-selected]:bg-accent
    [&_.tok-string]:text-success [&_.tok-regexp]:text-success [&_.tok-number]:text-warning [&_.tok-bool]:text-link [&_.tok-propertyName]:text-foreground
    [&_.tok-null]:text-muted-foreground [&_.tok-invalid]:text-destructive [&_.tok-comment]:text-muted-foreground [&_.tok-variableName]:text-link [&_.tok-keyword]:text-link" />
}
