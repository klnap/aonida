import { IconButton, Icon, Button, ToggleGroup, ToggleGroupItem, Separator, Kbd, KbdGroup, DropdownMenu, Popover, Select, Tooltip, Heading, Text, FocusModal, Input } from 'aonida/ui'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { clipboardDestinations } from './clipboard-targets.js'
import { useBootstrap } from 'aonida/dashboard/api/dashboard-queries.js'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import type { Path } from 'react-hook-form'
import { useController, useFormContext } from 'react-hook-form'
import { Editor, Extension } from '@tiptap/core'
import type { Extensions, JSONContent } from '@tiptap/core'
import type { NodeViewProps } from '@tiptap/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEditor, EditorContent, useEditorState, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import Suggestion from '@tiptap/suggestion'
import { icons } from 'aonida/dashboard/components/icons.js'
import { menuItemLayout, menuItemColors } from 'aonida/dashboard/components/ui/menu-item-styles.js'
import type { DashboardActionIcon } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { cn as clx } from 'tailwind-variants/merge'
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { RichTextBlockActions, RichTextBlockMenu, selectedBlockPosition } from './rich-text-block-menu.js'
import { RichTextFeatureRegistry } from '@aonida/modules/browser'
import { LinkPicker } from 'aonida/dashboard/models/fields/link-picker.js'
import { RichTextContentsMenu } from './rich-text-contents-menu.js'
import { extractTableOfContents, normalizeHeadingAnchors } from '@aonida/modules/browser'
import type { TableOfContentsItem } from '@aonida/modules/browser'
import { validateRichText } from '@aonida/modules/browser'
import { useRichTextFeatureLoader, useRichTextFeatures } from './rich-text-context.js'
import type { RichTextFeatureDefinition } from '@aonida/modules/browser'
import { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE } from '@aonida/modules/browser'
import { AssetUsageControl, ChooseAssetModal, defaultUsage } from '@aonida/modules/media/dashboard/media/media-usage.js'
import { asUsage } from '@aonida/modules/media/dashboard/media/media-preview.js'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { DashboardField } from 'aonida/contracts/dashboard'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'
import { mediaQueryKey } from 'aonida/dashboard/api/media-state.js'
import { isDashboardMessage, message } from 'aonida/dashboard/i18n/errors.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { countRichTextCharacters, countRichTextWords, findRichTextMatches, refreshRichTextSearch, replaceRichTextMatch, richTextSearchExtension } from './rich-text-search.js'
import { mappedRichTextDiscussionSelections, richTextDiscussionSelections, setRichTextDiscussionSelections } from './rich-text-selection.js'
import type { SavedEditorSelection } from './rich-text-selection.js'
import { clipboardTextNodes } from './rich-text-markdown.js'

const noDiscussionSelections: readonly SavedEditorSelection[] = []
const emptyDocument: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] }
type Command = { id: string; icon: DashboardActionIcon; title(): string; group(): string; keywords: readonly string[]; run(editor: Editor): void }

type SlashMenu = {
  container: HTMLDivElement
  items: readonly Command[]
  active: number
  select(item: Command): void
}

export function RichTextFieldEditor({ field, disabled, name, client, locale, direction, focused, focusLabel, describedBy, invalid, discussionSelections, onDiscussionMappings, onCloseFocus, restoreFieldFocus }: {
  field: DashboardField; disabled: boolean; name: Path<Record<string, unknown>>; client: DashboardClient; locale?: string | undefined
  direction?: 'ltr' | 'rtl' | undefined
  discussionSelections?: readonly SavedEditorSelection[] | undefined
  onDiscussionMappings?: (mappings: ReturnType<typeof mappedRichTextDiscussionSelections>, value: JSONContent) => void
  focused: boolean; focusLabel: string; describedBy?: string | undefined; invalid?: boolean; onCloseFocus(): void; restoreFieldFocus(): void
}) {
  const { control } = useFormContext()
  const { t, i18n } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const queryClient = useQueryClient()
  const [slashMenu, setSlashMenu] = useState<SlashMenu>()
  const [clipboardImage, setClipboardImage] = useState<File>()
  const imageUploadInFlight = useRef(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const openImagePicker = useRef<() => void>(() => undefined)
  const controlled = useController({ control, name })
  const providedFeatures = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const [loadedFeatures, setLoadedFeatures] = useState<readonly RichTextFeatureDefinition[]>()
  const [featureLoadError, setFeatureLoadError] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findTerm, setFindTerm] = useState('')
  const [replaceTerm, setReplaceTerm] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [activeMatch, setActiveMatch] = useState(0)
  const searchRef = useRef({ query: '', caseSensitive: false, active: 0 })
  searchRef.current = { query: findTerm, caseSensitive, active: activeMatch }
  const features = loadedFeatures ?? providedFeatures
  const requestedCustom = (field.richTextFeatures ?? []).filter(feature => feature !== 'table' && feature !== 'taskList' && feature !== 'media')
  const missingFeature = requestedCustom.find(feature => !features.some(definition => definition.name === feature))
  useEffect(() => {
    if (!missingFeature || !loadFeatures || loadedFeatures) return
    let active = true
    void loadFeatures().then(definitions => { if (active) setLoadedFeatures(definitions) }).catch(() => { if (active) setFeatureLoadError(true) })
    return () => { active = false }
  }, [missingFeature, loadFeatures, loadedFeatures])
  const registry = useMemo(() => RichTextFeatureRegistry.fromFeatures(features), [features])
  const selectedFeatures = (field.richTextFeatures ?? []).filter(feature => feature === 'table' || feature === 'taskList' || feature === 'media' || features.some(definition => definition.name === feature))
  const extensions = useMemo(() => registry.resolve(selectedFeatures, field.excludedRichTextFeatures ?? []), [registry, field.richTextFeatures, field.excludedRichTextFeatures, features])
  const commands = useMemo(() => createCommands(extensions, registry.slashCommands(field.richTextFeatures), () => openImagePicker.current(), (key, options) => i18n.t(key, { ...options, ns: 'dashboard' })), [extensions, registry, field.richTextFeatures, i18n])
  const [schemaError, setSchemaError] = useState<'unsupported' | 'incompatible'>()
  const [initializedEditor, setInitializedEditor] = useState<Editor | null>(null)
  const lastEmittedValue = useRef<string | undefined>(undefined)
  const discussionMappingsRef = useRef(onDiscussionMappings)
  discussionMappingsRef.current = onDiscussionMappings
  const hydrated = useRef(false)
  const value = controlled.field.value
  const incoming = useMemo(() => {
    if (value === undefined || value === null) return { content: emptyDocument as JSONContent }
    if (JSON.stringify(value) === lastEmittedValue.current) return { content: value as JSONContent }
    try { return { content: validateRichText(value, extensions) } } catch { return { content: emptyDocument as JSONContent, error: 'incompatible' as const } }
  }, [extensions, value])
  const activeSchemaError = schemaError ?? incoming.error
  const invalidRef = useRef(Boolean(activeSchemaError || missingFeature || featureLoadError))
  invalidRef.current = Boolean(activeSchemaError || missingFeature || featureLoadError)
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const editorExtensions = useMemo<Extensions>(() => [
    ...extensions.map(extension => {
      if (extension.name === 'tableKit' && extension.options.table !== false) {
        return extension.configure({ table: { renderWrapper: true } })
      }
      if (extension.name === 'placeholder') return extension.configure({ placeholder: () => i18n.t('editor.richText.placeholder', { ns: 'dashboard' }) })
      if (extension.name === 'taskItem') return extension.configure({
        a11y: { checkboxLabel: (node: { textContent: string }) => node.textContent
          ? i18n.t('editor.richText.taskCheckbox', { ns: 'dashboard', text: node.textContent })
          : i18n.t('editor.richText.emptyTaskCheckbox', { ns: 'dashboard' }) },
      })
      if (extension.type !== 'node' || ![MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE].includes(extension.name)) return extension
      const kind = extension.name === MEDIA_IMAGE_NODE ? 'image' : 'video'
      return extension.extend({
        addNodeView() {
          return ReactNodeViewRenderer(function MediaNodeView(props: NodeViewProps) {
            const { t } = useTranslation('dashboard')
            const usage = asUsage(props.node.attrs.usage)
            return <NodeViewWrapper className="my-3 rounded-lg border border-ui-border-base p-3" contentEditable={false}
              tabIndex={-1} data-editorial-control="" data-editorial-node={props.node.attrs.id}
              data-editorial-media-model={usage?.model} data-editorial-media-id={usage?.assetId}
              data-editorial-poster-model={usage?.poster?.model} data-editorial-poster-id={usage?.poster?.assetId}>
              {usage ? <AssetUsageControl crossCollection client={client} model={usage.model} kind={kind} usage={usage} disabled={disabledRef.current || !props.editor.isEditable}
                onChange={next => { if (next) props.updateAttributes({ usage: next }); else props.deleteNode() }} /> : <p>{t('editor.richText.mediaUnavailable')}</p>}
            </NodeViewWrapper>
          })
        },
      })
    }),
    createSlashExtension(commands, i18n, setSlashMenu),
    richTextSearchExtension(() => searchRef.current, () => setFindOpen(true)),
    richTextDiscussionSelections,
  ], [extensions, commands, client, i18n])
  const editor = useEditor({
    extensions: editorExtensions,
    content: incoming.content,
    editable: !disabled && !activeSchemaError && !missingFeature && !featureLoadError,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    enableContentCheck: true,
    onCreate: ({ editor: current }) => setInitializedEditor(current),
    onContentError: () => setSchemaError('unsupported'),
    onUpdate: ({ editor: current, transaction }) => {
      if (transaction.getMeta('dashboardLanguage') || !hydrated.current || invalidRef.current) return
      const json = current.getJSON()
      lastEmittedValue.current = JSON.stringify(json)
      discussionMappingsRef.current?.(mappedRichTextDiscussionSelections(current), json)
      controlled.field.onChange(json)
    },
    editorProps: {
      handlePaste: (view, event) => {
        if (!view.editable || !view.state.schema.nodes[MEDIA_IMAGE_NODE] || event.clipboardData?.getData('text/plain').trim()) return false
        const image = [...(event.clipboardData?.files ?? [])].find(file => file.type.startsWith('image/'))
        if (!image) return false
        setClipboardImage(image)
        return true
      },
      attributes: {
        ...(field.localized && locale ? { lang: locale } : {}),
        ...(field.localized && direction ? { dir: direction } : {}),
        class: `wrap-anywhere font-sans text-[13px] leading-5 text-ui-fg-base caret-ui-fg-base outline-hidden
          [&>p]:mb-3 [&>:first-child]:mt-0 [&>:last-child]:mb-0
          [&_h1]:text-xl [&_h2]:text-base [&_h3]:text-sm [&_:is(h1,h2,h3)]:mt-5 [&_:is(h1,h2,h3)]:mb-2
          [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:ps-6 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:ps-6
          [&_blockquote]:my-4 [&_blockquote]:border-s-2 [&_blockquote]:border-ui-border-base [&_blockquote]:ps-3 [&_blockquote]:text-ui-fg-subtle
          [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:bg-ui-bg-subtle [&_pre]:p-3
          [&_code]:rounded-sm [&_code]:bg-ui-bg-subtle [&_code]:px-1 [&_code]:font-mono [&_pre_code]:bg-transparent [&_pre_code]:p-0
          [&_hr]:my-5 [&_hr]:border-ui-border-base [&_a]:text-ui-fg-interactive [&_a]:underline
          [&_table]:my-3 [&_table]:w-full [&_table]:table-fixed [&_table]:border-collapse
          [&_.tableWrapper]:my-3 [&_.tableWrapper_table]:my-0
          [&_:is(td,th)]:min-w-20 [&_:is(td,th)]:border [&_:is(td,th)]:border-ui-border-base [&_:is(td,th)]:p-2 [&_:is(td,th)]:align-top
          [&_th]:bg-ui-bg-subtle [&_.selectedCell]:bg-ui-bg-subtle
          [&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:ps-0
          [&_ul[data-type=taskList]_li]:flex [&_ul[data-type=taskList]_li]:items-baseline [&_ul[data-type=taskList]_li]:gap-2
          [&_[data-callout]]:my-3 [&_[data-callout]]:rounded-md [&_[data-callout]]:border [&_[data-callout]]:border-ui-border-base
          [&_[data-callout]]:border-s-2 [&_[data-callout]]:border-s-ui-border-interactive [&_[data-callout]]:bg-ui-bg-subtle [&_[data-callout]]:p-3
          [&_[data-callout][data-variant=warning]]:border-s-ui-border-base`.replace(/\s+/g, ' ').trim(),
        'aria-label': field.label ?? field.name,
        id: `field-${field.path}`,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-readonly': String(disabled),
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(invalid ? { 'aria-invalid': 'true' } : {}),
      },
    },
  }, [field.path, editorExtensions])
  const editorReady = editor?.isInitialized === true && initializedEditor === editor && !editor.isDestroyed
  useEffect(() => {
    if (!editorReady || !editor || editor.isDestroyed) return
    const editorProps = editor.options.editorProps
    const attributes = editorProps.attributes
    if (!attributes || typeof attributes === 'function') return
    const next: Record<string, string> = { ...attributes, 'aria-label': field.label ?? field.name, 'aria-readonly': String(disabled) }
    if (field.localized && locale) next.lang = locale
    else delete next.lang
    if (field.localized && direction) next.dir = direction
    else delete next.dir
    if (describedBy) next['aria-describedby'] = describedBy
    else delete next['aria-describedby']
    if (invalid) next['aria-invalid'] = 'true'
    else delete next['aria-invalid']
    editor.setOptions({ editorProps: { ...editorProps, attributes: next } })
  }, [editor, editorReady, field.label, field.name, field.localized, locale, direction, describedBy, invalid, disabled])
  useEffect(() => {
    if (editorReady && editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta('dashboardLanguage', true))
  }, [editor, editorReady, i18n.language])

  useEffect(() => {
    if (!editorReady || !editor) return
    hydrated.current = false
    const timer = window.setTimeout(() => { hydrated.current = true }, 0)
    return () => { window.clearTimeout(timer); hydrated.current = false }
  }, [editor, editorReady])
  useEffect(() => {
    if (!editorReady || !editor || editor.isDestroyed) return
    // Disabling edits during publication must not emit a form value change.
    editor.setEditable(!disabled && !activeSchemaError && !missingFeature && !featureLoadError, false)
  }, [editor, editorReady, disabled, activeSchemaError, missingFeature, featureLoadError])
  useEffect(() => {
    if (!editorReady || !editor || editor.isDestroyed || value === undefined || activeSchemaError) return
    try {
      // Local keystrokes already changed the live editor. Do not feed that same
      // value back through setContent: it can race editor teardown/recreation and
      // resets ProseMirror selection/history unnecessarily.
      if (JSON.stringify(value) === lastEmittedValue.current) return
      const validated = value === null ? emptyDocument : normalizeHeadingAnchors(validateRichText(value, extensions, false))
      if (!editor.state.doc.eq(editor.schema.nodeFromJSON(validated)) && !editor.isDestroyed) {
        editor.commands.setContent(validated, { emitUpdate: false, errorOnInvalidContent: true })
      }
    } catch {
      if (editor.isDestroyed) return
      setSchemaError('incompatible')
    }
  }, [editor, editorReady, value, extensions, activeSchemaError])

  const state = useEditorState({ editor, selector: ({ editor: current }) => {
    if (!current?.isInitialized || current.isDestroyed) return null
    return {
      bold: current.isActive('bold'), italic: current.isActive('italic'), underline: current.isActive('underline'),
      strike: current.isActive('strike'), code: current.isActive('code'), bullet: current.isActive('bulletList'),
      ordered: current.isActive('orderedList'), task: current.isActive('taskList'), table: current.isActive('table'),
      canUndo: current.can().undo(), canRedo: current.can().redo(), block: selectedBlockPosition(current),
      style: [1, 2, 3].find(level => current.isActive('heading', { level })) ?? (current.isActive('blockquote') ? 'quote' : 'paragraph'),
    }
  } })
  const [statistics, setStatistics] = useState({ words: 0, characters: 0 })
  useEffect(() => {
    if (!editorReady || !editor || editor.isDestroyed) return
    const update = () => {
      const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', ' ')
      setStatistics({ words: countRichTextWords(text, i18n.language), characters: countRichTextCharacters(text, i18n.language) })
    }
    update()
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => { if (transaction.docChanged) update() }
    editor.on('transaction', onTransaction)
    return () => { editor.off('transaction', onTransaction) }
  }, [editor, editorReady, i18n.language])
  const matches = editor ? findRichTextMatches(editor.state.doc, findTerm, caseSensitive) : []
  useEffect(() => {
    if (matches.length && activeMatch >= matches.length) setActiveMatch(matches.length - 1)
  }, [matches.length, activeMatch])
  const updateSearch = (term: string, sensitive = caseSensitive, active = 0) => {
    setFindTerm(term)
    setCaseSensitive(sensitive)
    setActiveMatch(active)
    searchRef.current = { query: term, caseSensitive: sensitive, active }
    if (editor && !editor.isDestroyed) refreshRichTextSearch(editor)
  }
  const navigateMatch = (direction: -1 | 1) => {
    if (!matches.length || !editor || editor.isDestroyed) return
    const next = (activeMatch + direction + matches.length) % matches.length
    setActiveMatch(next)
    searchRef.current = { query: findTerm, caseSensitive, active: next }
    refreshRichTextSearch(editor)
    const match = matches[next]!
    editor.commands.setTextSelection(match)
    editor.view.dom.querySelector<HTMLElement>(`[data-search-match="${next}"]`)?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  const replaceActive = () => {
    const match = matches[activeMatch]
    if (!match || !editor?.isEditable) return
    replaceRichTextMatch(editor, match, replaceTerm)
    setActiveMatch(Math.min(activeMatch, Math.max(matches.length - 2, 0)))
  }
  const replaceAll = () => {
    if (!editor?.isEditable || !matches.length) return
    const tr = editor.state.tr
    for (const match of [...matches].reverse()) tr.insertText(replaceTerm, match.from, match.to)
    editor.view.dispatch(tr)
    editor.commands.setTextSelection(Math.min(editor.state.doc.content.size, matches[0]!.from + replaceTerm.length))
  }
  useLayoutEffect(() => {
    if (editorReady && editor) setRichTextDiscussionSelections(editor, discussionSelections ?? noDiscussionSelections)
  }, [editor, editorReady, discussionSelections])

  const [contentSurface, setContentSurface] = useState<HTMLDivElement | null>(null)
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const [toolbarWidth, setToolbarWidth] = useState(0)
  useEffect(() => {
    if (!toolbar) return
    const observer = new ResizeObserver(entries => setToolbarWidth(entries[0]?.contentRect.width ?? 0))
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [toolbar])
  const [linkOpen, setLinkOpen] = useState(false)
  const [mediaKind, setMediaKind] = useState<'image' | 'video'>()
  const supportsMedia = selectedFeatures.includes('media')
  const mediaModels = useBootstrap()
  const uploads = supportsMedia ? mediaModels.data?.models.filter(model => model.upload) ?? [] : []
  openImagePicker.current = () => {
    if (uploads.length) setMediaKind('image')
    else dashboardToast.info(message('editor.richText.noMediaCollection'))
  }
  const imageTargets = clipboardImage && mediaModels.data?.mutationsAllowed === true
    ? uploads.flatMap(model => dashboardActions(model).create
      ? clipboardDestinations(model.upload, clipboardImage).map(destination => ({ model, destination }))
      : []) : []

  const focusEditor = () => {
    if (editor && !editor.isDestroyed && editor.isInitialized) editor.commands.focus()
  }
  const presentEditor = (surface: ReactNode, canFocusEditor = false) => focused ? <FocusModal open onOpenChange={open => {
    if (!open) onCloseFocus()
  }}>
    <FocusModal.Content onOpenAutoFocus={event => {
      if (!canFocusEditor) return
      event.preventDefault()
      requestAnimationFrame(focusEditor)
    }} onCloseAutoFocus={event => {
      event.preventDefault()
      requestAnimationFrame(restoreFieldFocus)
    }}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{focusLabel}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body>
        <FocusModal.Description className="sr-only">{field.description ?? t('editor.richText.editorDescription')}</FocusModal.Description>
        <div className="px-8 py-8 sm:px-12">
          <div className="mx-auto w-full min-w-0 max-w-[70ch] text-sm">{surface}</div>
        </div>
      </FocusModal.Body>
      <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary"><Icon icon={icons.control.selected} />{t('editor.richText.done')}</Button></FocusModal.Close></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal> : surface

  if (missingFeature && !featureLoadError) return presentEditor(<div className="grid gap-1 p-3 text-sm text-ui-fg-subtle" role="status">{t('editor.richText.loadingFeatures')}</div>)
  if (featureLoadError || missingFeature) return presentEditor(<div className="grid gap-1 rounded-md border border-ui-fg-error p-3 text-sm text-ui-fg-subtle [&>strong]:text-ui-fg-error" role="alert"><strong className="font-normal">{t('editor.richText.unavailableFeature')}</strong><span>{featureLoadError ? t('editor.richText.errors.loadFeatures') : t('editor.richText.moduleFeatureMissing', { feature: missingFeature })}</span><small>{t('editor.richText.storedValueUnchanged')}</small></div>)
  if (activeSchemaError) return presentEditor(<div className="grid gap-1 rounded-md border border-ui-fg-error p-3 text-sm text-ui-fg-subtle [&>strong]:text-ui-fg-error" role="alert"><strong className="font-normal">{t('editor.richText.unsafeEdit')}</strong><span>{t(activeSchemaError === 'unsupported' ? 'editor.richText.unsupportedContent' : 'editor.richText.schemaIncompatible')}</span><small>{t('editor.richText.storedValueUnchanged')}</small></div>)
  if (!editorReady || !editor) return presentEditor(<div className="grid gap-1 p-3 text-sm text-ui-fg-subtle" role="status">{t('editor.richText.preparing')}</div>)
  const pasteText = async (mode: 'markdown' | 'table') => {
    focusEditor()
    try {
      const text = await navigator.clipboard.readText()
      if (text.length > 100_000) throw message('editor.richText.errors.clipboardTooLarge')
      if (!editor.isEditable || editor.isDestroyed || !text.trim()) return
      const nodes = clipboardTextNodes(editor, text, mode, message('editor.richText.errors.tableShape'))
      if (!editor.chain().focus().insertContent(nodes).run()) throw message('editor.richText.errors.clipboardInsert')
    } catch (error) {
      dashboardToast.error(error instanceof DashboardRequestError || isDashboardMessage(error) ? error : message('editor.richText.errors.clipboardRead'))
    }
  }
  const insertClipboardImage = async (target: typeof imageTargets[number]) => {
    if (!clipboardImage || imageUploadInFlight.current || !editor.isEditable || !imageTargets.includes(target)) return
    const { model: { id: model }, destination } = target
    const snapshot = editor.state.doc
    const end = editor.state.selection.$to
    const position = end.depth > 0 ? end.after(1) : end.pos
    imageUploadInFlight.current = true
    setUploadingImage(true)
    setClipboardImage(undefined)
    try {
      const result = await client.uploadAsset(model, clipboardImage, 'image', undefined, destination ? { destination } : {})
      void queryClient.invalidateQueries({ queryKey: mediaQueryKey })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] })
      if (!result.document) throw message('editor.richText.errors.imageNotLoaded')
      if (editor.isDestroyed || !editor.isEditable || !snapshot.eq(editor.state.doc)) {
        dashboardToast.info(message('editor.richText.imageUploadedSelectFromLibrary'))
        return
      }
      const usage = asUsage({ model, assetId: result.document.id, framing: result.document.framing ?? {}, alt: result.document.alt })
      if (!usage || !editor.chain().focus().insertContentAt(position, { type: MEDIA_IMAGE_NODE, attrs: { id: crypto.randomUUID(), usage } }).run()) {
        dashboardToast.info(message('editor.richText.imageUploadedSelectFromLibrary'))
      }
    } catch (error) {
      dashboardToast.error(error instanceof DashboardRequestError || isDashboardMessage(error) ? error : message('errors.unexpected'))
    }
    finally { imageUploadInFlight.current = false; setUploadingImage(false) }
  }
  const linkAttributes = linkOpen ? editor.getAttributes('link') : {}
  const applyLink = (href?: string, targetBlank = false): void => {
    const chain = editor.chain().focus().extendMarkRange('link')
    if (href) chain.setLink({ href, target: targetBlank ? '_blank' : null, rel: 'noopener noreferrer' }).run()
    else chain.unsetLink().run()
    setLinkOpen(false)
  }
  const showMarks = toolbarWidth >= 350
  const showHistory = toolbarWidth >= 520
  const marks = availableToggles(editor.schema.marks, [
    { id: 'bold', label: t('editor.richText.bold'), icon: <span aria-hidden="true" className="inline-grid size-4 place-items-center text-sm font-bold">B</span>, active: state?.bold, disabled: !editor.schema.marks.bold || !editor.can().toggleBold(), shortcut: 'Mod+B', run: () => editor.chain().focus().toggleBold().run() },
    { id: 'italic', label: t('editor.richText.italic'), icon: <span aria-hidden="true" className="inline-grid size-4 place-items-center text-sm italic">I</span>, active: state?.italic, disabled: !editor.schema.marks.italic || !editor.can().toggleItalic(), shortcut: 'Mod+I', run: () => editor.chain().focus().toggleItalic().run() },
    { id: 'underline', label: t('editor.richText.underline'), icon: <span aria-hidden="true" className="inline-grid size-4 place-items-center text-sm underline">U</span>, active: state?.underline, disabled: !editor.schema.marks.underline || !editor.can().toggleUnderline(), shortcut: 'Mod+U', run: () => editor.chain().focus().toggleUnderline().run() },
  ])
  const advanced = availableToggles(editor.schema.marks, [
    { id: 'strike', label: t('editor.richText.strikethrough'), icon: <span aria-hidden="true" className="inline-grid size-4 place-items-center text-sm line-through">S</span>, active: state?.strike, disabled: !editor.schema.marks.strike || !editor.can().toggleStrike(), run: () => editor.chain().focus().toggleStrike().run() },
    { id: 'code', label: t('editor.richText.inlineCode'), icon: <Icon icon={icons.editor.code} />, active: state?.code, disabled: !editor.schema.marks.code || !editor.can().toggleCode(), run: () => editor.chain().focus().toggleCode().run() },
  ])
  const listActions = availableToggles(editor.schema.nodes, [
    { id: 'bulletList', label: t('editor.richText.bulletList'), icon: <Icon icon={icons.editor.bulletList} />, active: state?.bullet, run: () => editor.chain().focus().toggleBulletList().run() },
    { id: 'orderedList', label: t('editor.richText.orderedList'), icon: <Icon icon={icons.editor.orderedList} />, active: state?.ordered, run: () => editor.chain().focus().toggleOrderedList().run() },
    { id: 'taskList', label: t('editor.richText.taskList'), icon: <Icon icon={icons.editor.checklist} />, active: state?.task, run: () => editor.chain().focus().toggleTaskList().run() },
  ])
  const history: EditorAction[] = [
    { label: t('editor.richText.undo'), icon: <Icon icon={icons.editor.undo} />, disabled: !state?.canUndo, shortcut: 'Mod+Z', run: () => editor.chain().focus().undo().run() },
    { label: t('editor.richText.redo'), icon: <Icon icon={icons.editor.redo} />, disabled: !state?.canRedo, shortcut: 'Mod+Shift+Z', run: () => editor.chain().focus().redo().run() },
  ]
  const insertActions: EditorAction[] = [
    ...(supportsMedia && uploads.length > 0 ? [
      { label: t('editor.richText.insertImage'), icon: <Icon icon={icons.content.image} />, run: () => setMediaKind('image') },
      { label: t('editor.richText.insertVideo'), icon: <Icon icon={icons.content.video} />, run: () => setMediaKind('video') },
    ] : []),
    ...(editor.schema.nodes.table ? [{ label: t('editor.richText.insertTable'), icon: <Icon icon={icons.editor.table} />, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() }] : []),
    ...(editor.schema.nodes.codeBlock ? [{ label: t('editor.richText.codeBlock'), icon: <Icon icon={icons.editor.code} />, run: () => editor.chain().focus().toggleCodeBlock().run() }] : []),
    ...(field.richTextFeatures?.includes('example.callout') && editor.schema.nodes.callout ? [{ label: t('editor.richText.insertCallout'), icon: <Icon icon={icons.editor.callout} />, run: () => editor.chain().focus().insertContent({ type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph' }] }).run() }] : []),
    ...(editor.schema.nodes.horizontalRule ? [{ label: t('editor.richText.divider'), icon: <Icon icon={icons.editor.divider} />, run: () => editor.chain().focus().setHorizontalRule().run() }] : []),
  ]
  const tableActions: EditorAction[] = [
    { label: t('editor.richText.addRow'), icon: <Icon icon={icons.action.insertAfter} />, run: () => editor.chain().focus().addRowAfter().run() },
    { label: t('editor.richText.deleteRow'), icon: <Icon icon={icons.action.delete} />, destructive: true, run: () => editor.chain().focus().deleteRow().run() },
    { label: t('editor.richText.addColumn'), icon: <Icon icon={icons.editor.insertColumn} />, run: () => editor.chain().focus().addColumnAfter().run() },
    { label: t('editor.richText.deleteColumn'), icon: <Icon icon={icons.action.delete} />, destructive: true, run: () => editor.chain().focus().deleteColumn().run() },
    { label: t('editor.richText.deleteTable'), icon: <Icon icon={icons.action.delete} />, destructive: true, run: () => editor.chain().focus().deleteTable().run() },
  ]
  const pressedMarks = marks.filter(mark => mark.active).map(mark => mark.id)
  const editorSurface = <section className={clx('min-w-0', focused ? 'bg-ui-bg-base' : 'rounded-md')}
    data-slot={focused ? undefined : 'rich-text-field'} data-readonly={disabled} data-invalid={invalid || undefined} aria-label={field.label ?? field.name}>
    {!disabled && <div ref={setToolbar} className={clx(
      'z-2 flex min-w-0 items-center gap-1 border-b border-ui-border-base px-2 py-1.5',
      focused ? 'sticky top-0 shrink-0 bg-ui-bg-base' : 'relative',
    )} role="group" aria-label={t('editor.richText.fieldFormatting', { field: field.label ?? field.name })}>
      <Select size="small" value={String(state?.style ?? 'paragraph')} onValueChange={value => {
        const chain = editor.chain().focus()
        if (value === 'quote') chain.toggleBlockquote().run()
        else if (value === '1' || value === '2' || value === '3') chain.toggleHeading({ level: Number(value) as 1 | 2 | 3 }).run()
        else chain.setParagraph().run()
      }}>
        <Select.Trigger aria-label={t('editor.richText.style')} className="w-28 min-w-0 shrink px-2"><Select.Value /></Select.Trigger>
        <Select.Content>
          <Select.Item value="paragraph">{t('editor.richText.paragraph')}</Select.Item>
          {editor.schema.nodes.heading && ([1, 2, 3] as const).map(level =>
            <Select.Item key={level} value={String(level)}>{t('editor.richText.heading', { level })}</Select.Item>)}
          {editor.schema.nodes.blockquote && <Select.Item value="quote">{t('editor.richText.quote')}</Select.Item>}
        </Select.Content>
      </Select>
      {showMarks && marks.length > 0 && <>
        <Separator orientation="vertical" className="my-1" />
        <ToggleGroup multiple size="sm" spacing={1} value={pressedMarks} aria-label={t('editor.richText.textFormatting')}
          onValueChange={values => marks.find(mark => values.includes(mark.id) !== pressedMarks.includes(mark.id))?.run()}>
          {marks.map(mark => <Tooltip key={mark.id} content={<EditorActionHint action={mark} />}>
            <ToggleGroupItem type="button" value={mark.id} aria-label={mark.label} disabled={mark.disabled}
              className="size-7 px-0 hover:bg-ui-bg-base-hover aria-pressed:bg-ui-bg-base-hover aria-pressed:text-ui-fg-interactive" onMouseDown={event => event.preventDefault()}>
              {mark.icon}
            </ToggleGroupItem>
          </Tooltip>)}
        </ToggleGroup>
      </>}
      {editor.schema.marks.link && <Popover open={linkOpen} onOpenChange={setLinkOpen}>
        <Tooltip content={t('editor.richText.editLink')}>
          <Popover.Trigger asChild><IconButton type="button" size="small" variant="ghost"
            aria-label={t('editor.richText.editLink')} onMouseDown={event => event.preventDefault()}><Icon icon={icons.editor.link} /></IconButton></Popover.Trigger>
        </Tooltip>
        <Popover.Content className="w-[min(360px,calc(100vw-32px))]" align="start" onCloseAutoFocus={event => {
          event.preventDefault()
          focusEditor()
        }}>
          {linkOpen && <LinkPicker client={client} locale={locale} value={typeof linkAttributes.href === 'string' ? linkAttributes.href : ''}
            newTab={linkAttributes.target === '_blank'} apply={applyLink} remove={() => applyLink()} />}
        </Popover.Content>
      </Popover>}
      {showMarks && listActions.length > 0 && <EditorMenu label={t('editor.richText.commandGroups.lists')} icon={<Icon icon={icons.editor.bulletList} />}>
        {commit => <EditorMenuActions actions={listActions} commit={commit} />}
      </EditorMenu>}
      {insertActions.length > 0 && <EditorMenu label={t('editor.richText.insert')} icon={<Icon icon={icons.action.create} />} showLabel={toolbarWidth >= 420}>
        {commit => <EditorMenuActions actions={insertActions} commit={commit} />}
      </EditorMenu>}
      <EditorMenu label={t('editor.richText.moreActions')} icon={<Icon icon={icons.control.menu} />} align="end">
        {commit => <>
          {(!showMarks || advanced.length > 0) && <DropdownMenu.Group>
            <DropdownMenu.Label>{t('editor.richText.textFormatting')}</DropdownMenu.Label>
            <EditorMenuActions actions={showMarks ? advanced : [...marks, ...advanced]} commit={commit} />
          </DropdownMenu.Group>}
          {!showMarks && listActions.length > 0 && <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger><Icon icon={icons.editor.bulletList} />{t('editor.richText.commandGroups.lists')}</DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent className="w-max"><EditorMenuActions actions={listActions} commit={commit} /></DropdownMenu.SubContent>
          </DropdownMenu.Sub>}
          <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger><Icon icon={icons.action.paste} />{t('editor.richText.pasteAs')}</DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent className="w-max">
              <DropdownMenu.Item onSelect={() => commit(() => void pasteText('markdown'))}><Icon icon={icons.editor.markdown} />{t('editor.richText.markdownBlocks')}</DropdownMenu.Item>
              {editor.schema.nodes.table && <DropdownMenu.Item onSelect={() => commit(() => void pasteText('table'))}><Icon icon={icons.editor.table} />{t('editor.richText.tabSeparatedTable')}</DropdownMenu.Item>}
            </DropdownMenu.SubContent>
          </DropdownMenu.Sub>
          {state?.block !== undefined && <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger><Icon icon={icons.action.configure} />{t('editor.richText.selectedBlockControls')}</DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent className="w-max">
              <RichTextBlockActions editor={editor} position={state.block} onAction={commit} />
            </DropdownMenu.SubContent>
          </DropdownMenu.Sub>}
          {state?.table && <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger><Icon icon={icons.editor.table} />{t('editor.richText.tableControls')}</DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent className="w-max"><EditorMenuActions actions={tableActions} commit={commit} /></DropdownMenu.SubContent>
          </DropdownMenu.Sub>}
          {!showHistory && <><DropdownMenu.Separator /><EditorMenuActions actions={history} commit={commit} /></>}
        </>}
      </EditorMenu>
      <span className="ms-auto" />
      {showHistory && history.map(action => <Tooltip key={action.label} content={<EditorActionHint action={action} />}>
        <IconButton type="button" size="small" variant="ghost" aria-label={action.label} disabled={action.disabled}
          onMouseDown={event => event.preventDefault()} onClick={action.run}>{action.icon}</IconButton>
      </Tooltip>)}
    </div>}
    {!disabled && supportsMedia && uploads.length > 0 && mediaKind && <ChooseAssetModal client={client} kind={mediaKind} onClose={() => {
      setMediaKind(undefined)
      focusEditor()
    }} onSelect={choice => {
      if (editor.isDestroyed || !editor.isEditable) return
      const end = editor.state.selection.$to
      // Insert after the current block. A selected atom is edited through its own controls.
      const position = end.depth > 0 ? end.after(1) : end.pos
      editor.chain().focus().insertContentAt(position, {
        type: mediaKind === 'image' ? MEDIA_IMAGE_NODE : MEDIA_VIDEO_NODE,
        attrs: { id: crypto.randomUUID(), usage: defaultUsage(choice) },
      }).run()
      setMediaKind(undefined)
    }} />}
    {!disabled && (clipboardImage || uploadingImage) && <div className="flex flex-wrap items-center gap-2 border-b border-ui-border-base p-3">
      <Text size="small" className="me-auto">{uploadingImage ? t('editor.richText.uploadImage') : t('editor.richText.clipboardImage')}</Text>
      {imageTargets.map(target => <Button key={JSON.stringify([target.model.id, target.destination])} type="button" size="sm" variant="secondary" onClick={() => void insertClipboardImage(target)}>
        <Icon icon={icons.action.upload} />{t('editor.richText.uploadTo', { collection: target.model.label })}
        {target.destination && <span> · {target.destination}</span>}
      </Button>)}
      {!uploadingImage && <><Button type="button" size="sm" variant="ghost" onClick={() => setClipboardImage(undefined)}><Icon icon={icons.action.discard} />{t('editor.richText.discard')}</Button>
        {!imageTargets.length && <Text size="small" className="text-ui-fg-subtle">{t('editor.richText.noWritableImageCollection')}</Text>}</>}
    </div>}
    <div ref={setContentSurface} data-focused={focused} className={clx(
      'group/editor relative',
      focused ? 'py-6' : 'px-4 py-5 md:px-6',
      !focused && !disabled && 'min-h-70 ps-10 md:ps-10',
    )}>
      <EditorContent editor={editor} data-editorial-rich-text-ready={editorReady || undefined} className={clx(
        'has-[:focus-visible]:outline has-[:focus-visible]:outline-ui-border-interactive has-[:focus-visible]:outline-offset-4',
        '[&_.rich-text-search-match]:rounded-sm [&_.rich-text-search-match]:bg-ui-tag-orange-bg [&_.rich-text-search-match-active]:bg-ui-tag-orange-text [&_.rich-text-search-match-active]:text-ui-fg-base',
        focused && '[&_.tableWrapper]:max-w-full [&_.tableWrapper]:overflow-x-auto [&_.tableWrapper_table]:table-auto [&_pre]:max-w-full [&_pre]:whitespace-pre [&_pre]:wrap-normal',
      )} />
      {!disabled && <RichTextBlockMenu editor={editor} surface={contentSurface} selected={state?.block} />}
    </div>
    {slashMenu && createPortal(slashMenu.items.length === 0
      ? <span>{t('editor.richText.noMatchingBlocks')}</span>
      : slashMenu.items.map((item, index) => <Fragment key={item.id}>
        {item.group() !== slashMenu.items[index - 1]?.group() && <small className="px-2 py-1 text-xs uppercase text-ui-fg-subtle">{item.group()}</small>}
        <button type="button" role="option" aria-selected={index === slashMenu.active}
          className={clx(menuItemLayout, menuItemColors.default, 'w-full rounded-sm px-2 py-1.5 text-start hover:bg-ui-bg-subtle focus-visible:outline-2 focus-visible:outline-ui-border-interactive aria-selected:bg-ui-bg-subtle')}
          onPointerDown={event => {
            event.preventDefault()
            slashMenu.select(item)
          }}>
          <Icon icon={item.icon} />{item.title()}
        </button>
      </Fragment>), slashMenu.container)}
    <footer className={clx('flex min-h-9 items-center gap-2 border-t border-ui-border-base px-2 text-xs text-ui-fg-subtle',
      focused && 'sticky bottom-0 bg-ui-bg-base')}>
      <EditorContentsMenu editor={editor} />
      <Popover open={findOpen} onOpenChange={open => {
        setFindOpen(open)
        if (!open) {
          updateSearch('', caseSensitive, 0)
          if (!disabled) requestAnimationFrame(focusEditor)
        } else requestAnimationFrame(() => document.getElementById(`rich-text-find-${field.path}`)?.focus())
      }}>
        <Tooltip content={<EditorActionHint action={{ label: t('editor.richText.findReplace'), shortcut: 'Mod+F', run: () => undefined }} />}>
          <Popover.Trigger asChild><IconButton type="button" size="small" variant="ghost" aria-label={t('editor.richText.findReplace')}><icons.navigation.search aria-hidden="true" /></IconButton></Popover.Trigger>
        </Tooltip>
        <Popover.Content className="w-[min(420px,calc(100vw-32px))] p-3" align="start" onCloseAutoFocus={event => {
          event.preventDefault()
          if (!disabled) requestAnimationFrame(focusEditor)
        }}>
          <div className="grid gap-2">
            <div className="flex gap-2">
              <Input id={`rich-text-find-${field.path}`} value={findTerm} placeholder={t('editor.richText.find')} aria-label={t('editor.richText.find')}
                onChange={event => updateSearch(event.currentTarget.value)} onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); navigateMatch(event.shiftKey ? -1 : 1) }
                  if (event.key === 'Escape') { event.preventDefault(); setFindOpen(false) }
                }} />
              <span className="min-w-16 self-center text-end text-xs tabular-nums" role="status" aria-live="polite"
                aria-label={matches.length ? t('editor.richText.matchPosition', { current: Math.min(activeMatch + 1, matches.length), total: matches.length }) : t('editor.richText.noMatches')}>
                {matches.length ? `${Math.min(activeMatch + 1, matches.length)} / ${matches.length}` : '0 / 0'}
              </span>
            </div>
            <div className="flex gap-1">
              <Button type="button" size="sm" variant={caseSensitive ? 'secondary' : "ghost"} aria-pressed={caseSensitive} onClick={() => updateSearch(findTerm, !caseSensitive)}>{t('editor.richText.matchCase')}</Button>
              <span className="ms-auto" />
              <IconButton type="button" size="small" variant="ghost" aria-label={t('editor.richText.previousMatch')} disabled={!matches.length} onClick={() => navigateMatch(-1)}><icons.control.up aria-hidden="true" /></IconButton>
              <IconButton type="button" size="small" variant="ghost" aria-label={t('editor.richText.nextMatch')} disabled={!matches.length} onClick={() => navigateMatch(1)}><icons.control.down aria-hidden="true" /></IconButton>
            </div>
            {editor.isEditable && <div className="flex gap-2 border-t border-ui-border-base pt-2">
              <Input value={replaceTerm} placeholder={t('editor.richText.replaceWith')} aria-label={t('editor.richText.replaceWith')} onChange={event => setReplaceTerm(event.currentTarget.value)} />
              <Button type="button" size="sm" variant="secondary" disabled={!matches.length} onClick={replaceActive}>{t('editor.richText.replace')}</Button>
              <Button type="button" size="sm" variant="secondary" disabled={!matches.length} onClick={replaceAll}>{t('editor.richText.replaceAll')}</Button>
            </div>}
          </div>
        </Popover.Content>
      </Popover>
      <span className="ms-auto text-end tabular-nums">{t('editor.richText.wordsAndCharacters', {
        words: t('editor.richText.words', { count: statistics.words }),
        characters: t('editor.fields.characters', { count: statistics.characters }),
      })}</span>
    </footer>
  </section>
  return presentEditor(editorSurface, !disabled)
}

type EditorShortcut = 'Mod+B' | 'Mod+I' | 'Mod+U' | 'Mod+Z' | 'Mod+Shift+Z' | 'Mod+F'
type EditorAction = { label: string; icon?: ReactNode; destructive?: boolean; disabled?: boolean; shortcut?: EditorShortcut; run(): void }
type ToggleAction = EditorAction & { id: string; active: boolean | undefined }
type CommitAction = (run?: () => void) => void

function availableToggles(schema: Record<string, unknown>, actions: ToggleAction[]) {
  return actions.filter(action => schema[action.id] !== undefined)
}

function EditorActionHint({ action }: { action: EditorAction }) {
  const format = useFormatForDisplay()
  return <>{action.label}{action.shortcut && <KbdGroup className="ms-auto shrink-0">
    {format(action.shortcut, { parts: true }).map((key, index) => <Kbd key={index}>{key}</Kbd>)}
  </KbdGroup>}</>
}

function EditorMenuActions({ actions, commit }: {
  actions: readonly (EditorAction | ToggleAction)[]
  commit: CommitAction
}) {
  return actions.map(action => 'active' in action
    ? <DropdownMenu.CheckboxItem key={action.id} checked={Boolean(action.active)} disabled={action.disabled} closeOnClick
        onCheckedChange={() => commit(action.run)}>{action.icon}<EditorActionHint action={action} /></DropdownMenu.CheckboxItem>
    : <DropdownMenu.Item key={action.label} className={action.destructive ? "text-ui-fg-error" : undefined} disabled={action.disabled}
        onSelect={() => commit(action.run)}>{action.icon}<EditorActionHint action={action} /></DropdownMenu.Item>)
}

function EditorMenu({ label, icon, showLabel = false, align = 'start', children }: {
  label: string; icon: ReactNode; showLabel?: boolean; align?: 'start' | 'end'
  children(commit: CommitAction): ReactNode
}) {
  const ranAction = useRef(false)
  const commit: CommitAction = run => { ranAction.current = true; run?.() }
  return <DropdownMenu onOpenChange={open => { if (open) ranAction.current = false }}>
    <Tooltip content={label}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size={showLabel ? "sm" : "sm"} variant="ghost" aria-label={label}
          onMouseDown={event => event.preventDefault()}>{icon}{showLabel && label}</Button>
      </DropdownMenu.Trigger>
    </Tooltip>
    <DropdownMenu.Content className="w-max max-w-[calc(100vw-2rem)]" align={align} aria-label={label} onCloseAutoFocus={event => {
      if (ranAction.current) event.preventDefault()
    }}>
      {children(commit)}
    </DropdownMenu.Content>
  </DropdownMenu>
}

function createCommands(extensions: Extensions, moduleCommands: readonly NonNullable<RichTextFeatureDefinition['slashCommands']>[number][], openImage: () => void, t: (key: string, options?: { level?: number; defaultValue?: string }) => string): Command[] {
  const available = new Set(extensions.map(extension => extension.name))
  const output: Command[] = [
    { id: 'paragraph', icon: icons.editor.paragraph, title: () => t('editor.richText.paragraph'), group: () => t('editor.richText.commandGroups.text'), keywords: ['text'], run: editor => editor.chain().focus().setParagraph().run() },
    { id: 'heading2', icon: icons.content.heading, title: () => t('editor.richText.heading', { level: 2 }), group: () => t('editor.richText.commandGroups.text'), keywords: ['title'], run: editor => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { id: 'heading3', icon: icons.content.heading, title: () => t('editor.richText.heading', { level: 3 }), group: () => t('editor.richText.commandGroups.text'), keywords: ['subtitle'], run: editor => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { id: 'bulletList', icon: icons.editor.bulletList, title: () => t('editor.richText.bulletList'), group: () => t('editor.richText.commandGroups.lists'), keywords: ['unordered'], run: editor => editor.chain().focus().toggleBulletList().run() },
    { id: 'orderedList', icon: icons.editor.orderedList, title: () => t('editor.richText.orderedList'), group: () => t('editor.richText.commandGroups.lists'), keywords: ['numbered'], run: editor => editor.chain().focus().toggleOrderedList().run() },
    { id: 'blockquote', icon: icons.editor.quote, title: () => t('editor.richText.quote'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['citation'], run: editor => editor.chain().focus().toggleBlockquote().run() },
    { id: 'horizontalRule', icon: icons.editor.divider, title: () => t('editor.richText.divider'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['rule'], run: editor => editor.chain().focus().setHorizontalRule().run() },
    { id: 'codeBlock', icon: icons.editor.code, title: () => t('editor.richText.codeBlock'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['code'], run: editor => editor.chain().focus().toggleCodeBlock().run() },
  ]
  if (available.has('taskList')) output.push({ id: 'taskList', icon: icons.editor.checklist, title: () => t('editor.richText.taskList'), group: () => t('editor.richText.commandGroups.lists'), keywords: ['checklist'], run: editor => editor.chain().focus().toggleTaskList().run() })
  if (available.has(MEDIA_IMAGE_NODE)) output.push({ id: 'mediaImage', icon: icons.content.image, title: () => t('editor.richText.slashCommands.image'), group: () => t('editor.richText.commandGroups.media'), keywords: ['asset', 'photo'], run: openImage })
  if (available.has('table')) output.push({ id: 'table', icon: icons.editor.table, title: () => t('editor.richText.slashCommands.table'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['grid'], run: editor => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() })
  for (const command of moduleCommands) output.push({
    id: command.messages?.title ?? command.title,
    icon: icons.content.document,
    title: () => command.messages ? t(command.messages.title, { defaultValue: command.title }) : command.title,
    group: () => command.messages?.group ? t(command.messages.group, { defaultValue: command.group }) : command.group,
    keywords: command.keywords ?? [],
    run: editor => command.command(editor),
  })
  return output
}

function createSlashExtension(commands: readonly Command[], language: import('i18next').i18n, setMenu: (menu: SlashMenu | undefined) => void): Extension {
  return Extension.create({
    name: 'slashCommands',
    addProseMirrorPlugins() {
      const editor = this.editor
      let popup: HTMLDivElement | undefined
      let unmount: (() => void) | undefined
      let active = 0
      let current: ((item: Command) => void) | undefined
      const matches = (query: string) => {
        const normalize = (value: string) => value.toLocaleLowerCase(language.language)
        return commands.filter(item => normalize(`${item.title()} ${item.group()} ${item.keywords.join(' ')}`).includes(normalize(query)))
      }
      const close = () => {
        language.off('languageChanged', render)
        unmount?.()
        unmount = undefined
        popup = undefined
        current = undefined
        setMenu(undefined)
      }
      const render = (): void => {
        if (!popup || !current) return
        const items = matches(popup.dataset.query ?? '')
        active = Math.min(active, Math.max(items.length - 1, 0))
        setMenu({ container: popup, items, active, select: current })
      }
      return [Suggestion<Command, Command>({
        editor, char: '/', startOfLine: false, allowedPrefixes: [' ', '\n'],
        items: ({ query }) => matches(query),
        command: ({ editor: currentEditor, range, props }) => { currentEditor.chain().focus().deleteRange(range).run(); props.run(currentEditor) },
        render: () => ({
          onStart: props => { popup = document.createElement('div'); popup.className = 'z-[60] grid min-w-52 max-h-72 overflow-auto rounded-md border border-ui-border-base bg-ui-bg-base p-1.5 shadow-md'; popup.setAttribute('role', 'listbox'); popup.dataset.query = props.query; current = props.command; render(); unmount = props.mount(popup); language.on('languageChanged', render) },
          onUpdate: props => { if (!popup) return; popup.dataset.query = props.query; current = props.command; render() },
          onExit: close,
          onKeyDown: ({ event }) => {
            if (!popup || !current || event.isComposing || event.keyCode === 229) return false
            const query = popup.dataset.query ?? ''
            const items = matches(query)
            if (event.key === 'ArrowDown') { event.preventDefault(); active = (active + 1) % Math.max(items.length, 1); render(); return true }
            if (event.key === 'ArrowUp') { event.preventDefault(); active = (active - 1 + Math.max(items.length, 1)) % Math.max(items.length, 1); render(); return true }
            if (event.key === 'Enter' && items[active]) { event.preventDefault(); current(items[active]!); return true }
            if (event.key === 'Escape') { event.preventDefault(); return false }
            return false
          },
        }),
      })]
    },
  })
}

function EditorContentsMenu({ editor }: { readonly editor: Editor }) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<readonly TableOfContentsItem[]>([])
  useEffect(() => {
    if (!open) return
    const refresh = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) setItems(extractTableOfContents(editor.getJSON()))
    }
    editor.on('transaction', refresh)
    return () => { editor.off('transaction', refresh) }
  }, [editor, open])

  return <RichTextContentsMenu items={items} onOpenChange={next => {
    if (next) setItems(extractTableOfContents(editor.getJSON()))
    setOpen(next)
  }} onNavigate={id => {
    if (editor.isDestroyed) return false
    const heading = editor.view.dom.querySelector<HTMLElement>(`[data-heading-anchor="${CSS.escape(id)}"]`)
    if (!heading) return false
    let position: number | undefined
    editor.state.doc.descendants((node, at) => {
      if (node.type.name === 'heading' && node.attrs.anchor === id) { position = at + 1; return false }
      return position === undefined
    })
    if (position === undefined) return false
    editor.commands.setTextSelection(position)
    editor.commands.focus()
    heading.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    return editor.isFocused
  }} />
}
