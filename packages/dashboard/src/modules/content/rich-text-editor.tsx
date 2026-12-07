import { useBootstrap } from '../../core/api/dashboard-queries.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import type { Path } from 'react-hook-form'
import { useController, useFormContext } from 'react-hook-form'
import { Editor, Extension } from '@tiptap/core'
import type { Extensions, JSONContent } from '@tiptap/core'
import type { NodeViewProps } from '@tiptap/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEditor, EditorContent, useEditorState, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import Suggestion from '@tiptap/suggestion'
import { IconArrowRight as ArrowRight, IconArrowBackUp as ArrowUturnLeft, IconArrowsDiagonal as ArrowsPointingOut, IconCode as CodeEditor, IconPhoto as Image, IconInfoCircle as InformationCircle, IconLink as Link, IconList as ListBullet, IconListCheck as ListCheckbox, IconPlayerPlay as MediaPlay, IconMinus as Minus, IconListDetails as QueueList, IconTableOptions as TablePen } from '@tabler/icons-react'
import { cn as clx } from 'cn'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Popover } from "../../components/ui/popover.js"
import { Select } from "../../components/ui/select.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { RichTextFeatureRegistry } from '@aonida/backend/browser'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { LinkPicker } from './link-picker.js'
import { RichTextContentsMenu } from './rich-text-contents-menu.js'
import { extractTableOfContents, normalizeHeadingAnchors } from '@aonida/backend/browser'
import type { TableOfContentsItem } from '@aonida/backend/browser'
import { validateRichText } from '@aonida/backend/browser'
import { useRichTextFeatureLoader, useRichTextFeatures } from './rich-text-context.js'
import type { RichTextFeatureDefinition } from '@aonida/backend/browser'
import { MEDIA_IMAGE_NODE, MEDIA_VIDEO_NODE } from '@aonida/backend/browser'
import { AssetUsageControl, ChooseAssetModal, defaultUsage } from '../media/media-usage.js'
import { asUsage } from '../media/media-preview.js'
import type { DashboardClient } from '../../core/api/client.js'
import type { DashboardField } from '@aonida/backend/dashboard-contract'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { mediaQueryKey } from '../../core/api/media-state.js'
import { isDashboardMessage, message } from '../../i18n/errors.js'
import type { DashboardMessage } from '../../i18n/errors.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'

const emptyDocument: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] }
type Command = { id: string; title(): string; group(): string; keywords: readonly string[]; run(editor: Editor): void }

export function RichTextFieldEditor({ field, disabled, name, client, locale, focused, insideFieldFocus, focusLabel, describedBy, invalid, onCloseFocus, restoreFieldFocus }: {
  field: DashboardField; disabled: boolean; name: Path<Record<string, unknown>>; client: DashboardClient; locale?: string | undefined
  focused: boolean; insideFieldFocus: boolean; focusLabel: string; describedBy?: string | undefined; invalid?: boolean; onCloseFocus(): void; restoreFieldFocus(): void
}) {
  const { control } = useFormContext()
  const { t, i18n } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const queryClient = useQueryClient()
  const [clipboardImage, setClipboardImage] = useState<File>()
  const imageUploadInFlight = useRef(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const openImagePicker = useRef<() => void>(() => undefined)
  const controlled = useController({ control, name })
  const providedFeatures = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const [loadedFeatures, setLoadedFeatures] = useState<readonly RichTextFeatureDefinition[]>()
  const [featureLoadError, setFeatureLoadError] = useState(false)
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
            return <NodeViewWrapper className="my-3 rounded-lg border border-border p-3" contentEditable={false}>
              {usage ? <AssetUsageControl crossCollection client={client} model={usage.model} kind={kind} usage={usage} disabled={disabledRef.current || !props.editor.isEditable}
                onChange={next => { if (next) props.updateAttributes({ usage: next }); else props.deleteNode() }} /> : <p>{t('editor.richText.mediaUnavailable')}</p>}
            </NodeViewWrapper>
          })
        },
      })
    }),
    createSlashExtension(commands, i18n),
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
        class: `wrap-anywhere text-sm text-foreground outline-hidden
          [&>p]:mb-3 [&>:first-child]:mt-0 [&>:last-child]:mb-0
          [&_h1]:text-xl [&_h2]:text-base [&_h3]:text-sm [&_:is(h1,h2,h3)]:mt-5 [&_:is(h1,h2,h3)]:mb-2
          [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:ps-6 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:ps-6
          [&_blockquote]:my-4 [&_blockquote]:border-s-2 [&_blockquote]:border-input [&_blockquote]:ps-3 [&_blockquote]:text-muted-foreground
          [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3
          [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_pre_code]:bg-transparent [&_pre_code]:p-0
          [&_hr]:my-5 [&_hr]:border-border [&_a]:text-link [&_a]:underline
          [&_table]:my-3 [&_table]:w-full [&_table]:table-fixed [&_table]:border-collapse
          [&_:is(td,th)]:min-w-20 [&_:is(td,th)]:border [&_:is(td,th)]:border-border [&_:is(td,th)]:p-2 [&_:is(td,th)]:align-top
          [&_th]:bg-muted [&_.selectedCell]:bg-muted
          [&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:ps-0
          [&_ul[data-type=taskList]_li]:flex [&_ul[data-type=taskList]_li]:items-baseline [&_ul[data-type=taskList]_li]:gap-2
          [&_[data-callout]]:my-3 [&_[data-callout]]:rounded-md [&_[data-callout]]:border [&_[data-callout]]:border-border
          [&_[data-callout]]:border-s-2 [&_[data-callout]]:border-s-ring [&_[data-callout]]:bg-muted [&_[data-callout]]:p-3
          [&_[data-callout][data-variant=warning]]:border-s-input`.replace(/\s+/g, ' ').trim(),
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
    if (describedBy) next['aria-describedby'] = describedBy
    else delete next['aria-describedby']
    if (invalid) next['aria-invalid'] = 'true'
    else delete next['aria-invalid']
    editor.setOptions({ editorProps: { ...editorProps, attributes: next } })
  }, [editor, editorReady, field.label, field.name, describedBy, invalid, disabled])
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

  const state = useEditorState({ editor, selector: ({ editor: current }) => current?.isInitialized && !current.isDestroyed ? ({ bold: current.isActive('bold'), italic: current.isActive('italic'), underline: current.isActive('underline'), strike: current.isActive('strike'), code: current.isActive('code'), bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList'), quote: current.isActive('blockquote'), table: current.isActive('table'), canUndo: current.can().undo(), canRedo: current.can().redo(), words: countWords(current.getText()), selectedBlock: selectedBlock(current) }) : null })
  const [linkOpen, setLinkOpen] = useState(false)
  const [expandedLocally, setExpanded] = useState(false)
  const expanded = focused || expandedLocally
  const [mediaKind, setMediaKind] = useState<'image' | 'video'>()
  const supportsMedia = selectedFeatures.includes('media')
  const mediaModels = useBootstrap(supportsMedia)
  const uploads = mediaModels.data?.models.filter(model => model.upload) ?? []
  openImagePicker.current = () => {
    if (uploads.length) setMediaKind('image')
    else dashboardToast.info(message('editor.richText.noMediaCollection'))
  }
  const imageTargets = clipboardImage && mediaModels.data?.mutationsAllowed === true
    ? uploads.filter(model => model.upload?.mimeTypes.includes(clipboardImage.type) && clipboardImage.size <= model.upload.maxSizeBytes) : []

  const focusEditor = () => {
    if (editor && !editor.isDestroyed && editor.isInitialized) editor.commands.focus()
  }
  const presentEditor = (surface: ReactNode, canFocusEditor = false) => expanded ? <FocusModal open onOpenChange={open => {
    if (open) return
    setExpanded(false)
    if (focused) onCloseFocus()
  }}>
    <FocusModal.Content onOpenAutoFocus={event => {
      if (!canFocusEditor) return
      event.preventDefault()
      requestAnimationFrame(focusEditor)
    }} onCloseAutoFocus={event => {
      event.preventDefault()
      requestAnimationFrame(focused ? restoreFieldFocus : focusEditor)
    }}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{focusLabel}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="flex min-h-0 flex-1 overflow-auto">
        <FocusModal.Description className="sr-only">{field.description ?? t('editor.richText.editorDescription')}</FocusModal.Description>
        {surface}
      </FocusModal.Body>
      <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary">{t('editor.richText.done')}</Button></FocusModal.Close></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal> : surface

  if (missingFeature && !featureLoadError) return presentEditor(<div className="grid gap-1 p-3 text-sm text-muted-foreground" role="status">{t('editor.richText.loadingFeatures')}</div>)
  if (featureLoadError || missingFeature) return presentEditor(<div className="grid gap-1 rounded-md border border-destructive p-3 text-sm text-muted-foreground [&>strong]:text-destructive" role="alert"><strong>{t('editor.richText.unavailableFeature')}</strong><span>{featureLoadError ? t('editor.richText.errors.loadFeatures') : t('editor.richText.moduleFeatureMissing', { feature: missingFeature })}</span><small>{t('editor.richText.storedValueUnchanged')}</small></div>)
  if (activeSchemaError) return presentEditor(<div className="grid gap-1 rounded-md border border-destructive p-3 text-sm text-muted-foreground [&>strong]:text-destructive" role="alert"><strong>{t('editor.richText.unsafeEdit')}</strong><span>{t(activeSchemaError === 'unsupported' ? 'editor.richText.unsupportedContent' : 'editor.richText.schemaIncompatible')}</span><small>{t('editor.richText.storedValueUnchanged')}</small></div>)
  if (!editorReady || !editor) return presentEditor(<div className="grid gap-1 p-3 text-sm text-muted-foreground" role="status">{t('editor.richText.preparing')}</div>)
  const pasteText = async (mode: 'markdown' | 'table') => {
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
  const insertClipboardImage = async (model: string) => {
    if (!clipboardImage || imageUploadInFlight.current || !editor.isEditable || !imageTargets.some(target => target.id === model)) return
    const snapshot = editor.state.doc
    const end = editor.state.selection.$to
    const position = end.depth > 0 ? end.after(1) : end.pos
    imageUploadInFlight.current = true
    setUploadingImage(true)
    setClipboardImage(undefined)
    try {
      const result = await client.uploadAsset(model, clipboardImage, 'image')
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
  const editorSurface = <section className="rounded-md border border-border bg-background focus-within:border-ring data-[readonly=true]:bg-muted data-[expanded=true]:flex data-[expanded=true]:w-full data-[expanded=true]:flex-col data-[expanded=true]:rounded-none data-[expanded=true]:border-0" data-readonly={disabled} data-expanded={expanded} aria-label={field.label ?? field.name}>
    <div className={clx(
      'z-1 flex flex-wrap items-center gap-1 border-b border-border bg-muted p-1.5 [&_[aria-pressed=true]]:text-link',
      expanded ? 'sticky top-0 shrink-0' : 'relative',
    )} role="toolbar" aria-label={t('editor.richText.fieldFormatting', { field: field.label ?? field.name })}>
      {!disabled && <>
        <Select value={editor.isActive('heading', { level: 1 }) ? 'h1' : editor.isActive('heading', { level: 2 }) ? 'h2' : editor.isActive('heading', { level: 3 }) ? 'h3' : editor.isActive('blockquote') ? 'quote' : 'paragraph'} onValueChange={value => {
          const chain = editor.chain().focus()
          if (value === 'h1') chain.toggleHeading({ level: 1 }).run()
          else if (value === 'h2') chain.toggleHeading({ level: 2 }).run()
          else if (value === 'h3') chain.toggleHeading({ level: 3 }).run()
          else if (value === 'quote') chain.toggleBlockquote().run()
          else chain.setParagraph().run()
        }}>
          <Select.Trigger aria-label={t('editor.richText.style')} className="w-32"><Select.Value /></Select.Trigger>
          <Select.Content>
            <Select.Item value="paragraph">{t('editor.richText.paragraph')}</Select.Item>
            <Select.Item value="h1">{t('editor.richText.heading', { level: 1 })}</Select.Item>
            <Select.Item value="h2">{t('editor.richText.heading', { level: 2 })}</Select.Item>
            <Select.Item value="h3">{t('editor.richText.heading', { level: 3 })}</Select.Item>
            <Select.Item value="quote">{t('editor.richText.quote')}</Select.Item>
          </Select.Content>
        </Select>
        <ToolbarButton label={t('editor.richText.bold')} active={state?.bold} disabled={!editor.can().toggleBold()} onClick={() => editor.chain().focus().toggleBold().run()}><strong>{t('editor.richText.symbols.bold')}</strong></ToolbarButton>
        <ToolbarButton label={t('editor.richText.italic')} active={state?.italic} disabled={!editor.can().toggleItalic()} onClick={() => editor.chain().focus().toggleItalic().run()}><i>{t('editor.richText.symbols.italic')}</i></ToolbarButton>
        <ToolbarButton label={t('editor.richText.underline')} active={state?.underline} disabled={!editor.can().toggleUnderline()} onClick={() => editor.chain().focus().toggleUnderline().run()}><u>{t('editor.richText.symbols.underline')}</u></ToolbarButton>
        <ToolbarButton label={t('editor.richText.strikethrough')} active={state?.strike} disabled={!editor.can().toggleStrike()} onClick={() => editor.chain().focus().toggleStrike().run()}><s>{t('editor.richText.symbols.strikethrough')}</s></ToolbarButton>
        <ToolbarButton label={t('editor.richText.inlineCode')} active={state?.code} disabled={!editor.can().toggleCode()} onClick={() => editor.chain().focus().toggleCode().run()}><CodeEditor /></ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton label={t('editor.richText.bulletList')} active={state?.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}><ListBullet /></ToolbarButton>
        <ToolbarButton label={t('editor.richText.orderedList')} active={state?.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}><QueueList /></ToolbarButton>
        {editor.extensionManager.extensions.some(extension => extension.name === 'taskList') && <ToolbarButton label={t('editor.richText.taskList')} onClick={() => editor.chain().focus().toggleTaskList().run()}><ListCheckbox /></ToolbarButton>}
        <ToolbarButton label={t('editor.richText.codeBlock')} onClick={() => editor.chain().focus().toggleCodeBlock().run()}><CodeEditor /></ToolbarButton>
        <ToolbarButton label={t('editor.richText.divider')} onClick={() => editor.chain().focus().setHorizontalRule().run()}><Minus /></ToolbarButton>
        <ToolbarSeparator />
        <Popover open={linkOpen} onOpenChange={setLinkOpen}>
          <Tooltip content={t('editor.richText.editLink')}><Popover.Trigger asChild><IconButton type="button" size="icon-sm" variant="ghost"
            aria-label={t('editor.richText.editLink')} onMouseDown={event => event.preventDefault()}><Link aria-hidden="true" /></IconButton></Popover.Trigger></Tooltip>
          <Popover.Content className="w-[min(360px,calc(100vw-32px))]" align="start" onCloseAutoFocus={event => {
            event.preventDefault()
            if (!editor.isDestroyed) editor.commands.focus()
          }}>
            {linkOpen && <LinkPicker client={client} locale={locale} value={typeof linkAttributes.href === 'string' ? linkAttributes.href : ''}
              newTab={linkAttributes.target === '_blank'} apply={applyLink} remove={() => applyLink()} />}
          </Popover.Content>
        </Popover>
        {editor.extensionManager.extensions.some(extension => extension.name === 'table') && <ToolbarButton label={t('editor.richText.insertTable')} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><TablePen /></ToolbarButton>}
        {field.richTextFeatures?.includes('example.callout') && <ToolbarButton label={t('editor.richText.insertCallout')} onClick={() => editor.chain().focus().insertContent({ type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph' }] }).run()}><InformationCircle /></ToolbarButton>}
        {supportsMedia && uploads.length > 0 && <>
          <ToolbarButton label={t('editor.richText.insertImage')} onClick={() => setMediaKind('image')}><Image /></ToolbarButton>
          <ToolbarButton label={t('editor.richText.insertVideo')} onClick={() => setMediaKind('video')}><MediaPlay /></ToolbarButton>
          {mediaKind && <ChooseAssetModal client={client} kind={mediaKind} onClose={() => setMediaKind(undefined)} onSelect={choice => {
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
        </>}
        <DropdownMenu>
          <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="ghost">{t('editor.richText.pasteAs')}</Button></DropdownMenu.Trigger>
          <DropdownMenu.Content className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
            <DropdownMenu.Item onSelect={() => void pasteText('markdown')}>{t('editor.richText.markdownBlocks')}</DropdownMenu.Item>
            {editor.schema.nodes.table && <DropdownMenu.Item onSelect={() => void pasteText('table')}>{t('editor.richText.tabSeparatedTable')}</DropdownMenu.Item>}
          </DropdownMenu.Content>
        </DropdownMenu>
      </>}
      <span className="flex-1 max-md:hidden" />
      <EditorContentsMenu editor={editor} />
      {!disabled && !expanded && !insideFieldFocus && <Tooltip content={t('editor.richText.expand')}><IconButton variant="ghost" size="icon-sm" aria-label={t('editor.richText.expandAccessible')} onClick={() => setExpanded(true)}><ArrowsPointingOut /></IconButton></Tooltip>}
      {!disabled && <>
        <ToolbarButton label={t('editor.richText.undo')} disabled={!state?.canUndo} onClick={() => editor.chain().focus().undo().run()}><ArrowUturnLeft /></ToolbarButton>
        <ToolbarButton label={t('editor.richText.redo')} disabled={!state?.canRedo} onClick={() => editor.chain().focus().redo().run()}><ArrowRight /></ToolbarButton>
      </>}
    </div>
    {!disabled && (clipboardImage || uploadingImage) && <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
      <Text size="small" className="me-auto">{uploadingImage ? t('editor.richText.uploadImage') : t('editor.richText.clipboardImage')}</Text>
      {imageTargets.map(model => <Button key={model.id} type="button" size="sm" variant="secondary" onClick={() => void insertClipboardImage(model.id)}>{t('editor.richText.uploadTo', { collection: model.label })}</Button>)}
      {!uploadingImage && <><Button type="button" size="sm" variant="ghost" onClick={() => setClipboardImage(undefined)}>{t('editor.richText.discard')}</Button>
        {!imageTargets.length && <Text size="small" className="text-muted-foreground">{t('editor.richText.noWritableImageCollection')}</Text>}</>}
    </div>}
    {state?.selectedBlock && !disabled && <div className="flex flex-wrap items-center gap-1 border-b border-border bg-background px-2 py-1 [&>span]:me-auto [&>span]:text-xs [&>span]:text-muted-foreground" role="toolbar" aria-label={t('editor.richText.selectedBlockControls')}><span>{state.selectedBlock.type}</span><ToolbarButton label={t('editor.richText.insertBefore')} onClick={() => editor.commands.insertContentAt(state.selectedBlock!.from, { type: 'paragraph' })}>{t('editor.richText.before')}</ToolbarButton><ToolbarButton label={t('editor.richText.insertAfter')} onClick={() => editor.commands.insertContentAt(state.selectedBlock!.to, { type: 'paragraph' })}>{t('editor.richText.after')}</ToolbarButton><ToolbarButton label={t('editor.richText.duplicateBlock')} onClick={() => duplicateBlock(editor, state.selectedBlock!)}>{t('editor.richText.duplicateBlock')}</ToolbarButton><ToolbarButton label={t('editor.richText.moveBlockUp')} disabled={!state.selectedBlock.canMoveUp} onClick={() => moveBlock(editor, state.selectedBlock!, -1)}>↑</ToolbarButton><ToolbarButton label={t('editor.richText.moveBlockDown')} disabled={!state.selectedBlock.canMoveDown} onClick={() => moveBlock(editor, state.selectedBlock!, 1)}>↓</ToolbarButton><ToolbarButton label={t('editor.richText.deleteBlock')} onClick={() => editor.chain().focus().deleteNode(state.selectedBlock!.type).run()}>{t('editor.richText.deleteBlock')}</ToolbarButton></div>}
    <div className={expanded ? "relative min-h-[60vh] flex-1 p-4 md:px-[clamp(20px,7vw,88px)] md:py-9" : disabled ? "relative p-4 md:px-6 md:py-5" : "relative p-4 md:px-6 md:py-5 min-h-70"}>
      {!disabled && <BubbleMenu editor={editor} options={{ placement: 'top' }}><div className="z-1 flex items-center gap-1 rounded-md border border-border bg-background p-1 shadow-md [&_[aria-pressed=true]]:text-link" role="toolbar" aria-label={t('editor.richText.selectedTextFormatting')}><ToolbarButton label={t('editor.richText.bold')} active={state?.bold} onClick={() => editor.chain().focus().toggleBold().run()}>{t('editor.richText.symbols.bold')}</ToolbarButton><ToolbarButton label={t('editor.richText.italic')} active={state?.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><i>{t('editor.richText.symbols.italic')}</i></ToolbarButton><ToolbarButton label={t('editor.richText.underline')} active={state?.underline} onClick={() => editor.chain().focus().toggleUnderline().run()}><u>{t('editor.richText.symbols.underline')}</u></ToolbarButton><ToolbarButton label={t('editor.richText.strikethrough')} active={state?.strike} onClick={() => editor.chain().focus().toggleStrike().run()}><s>{t('editor.richText.symbols.strikethrough')}</s></ToolbarButton><ToolbarButton label={t('editor.richText.inlineCode')} active={state?.code} onClick={() => editor.chain().focus().toggleCode().run()}><CodeEditor /></ToolbarButton><ToolbarButton label={t('editor.richText.link')} onClick={() => setLinkOpen(true)}>{t('editor.richText.link')}</ToolbarButton></div></BubbleMenu>}
      <EditorContent editor={editor} className="has-[:focus-visible]:outline has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-offset-4" />
    </div>
    {state?.table && !disabled && <div className="flex flex-wrap items-center justify-end gap-1 border-t border-border bg-background p-1" role="toolbar" aria-label={t('editor.richText.tableControls')}><ToolbarButton label={t('editor.richText.addRow')} onClick={() => editor.chain().focus().addRowAfter().run()}>{t('editor.richText.addRow')}</ToolbarButton><ToolbarButton label={t('editor.richText.deleteRow')} onClick={() => editor.chain().focus().deleteRow().run()}>{t('editor.richText.deleteRow')}</ToolbarButton><ToolbarButton label={t('editor.richText.addColumn')} onClick={() => editor.chain().focus().addColumnAfter().run()}>{t('editor.richText.addColumn')}</ToolbarButton><ToolbarButton label={t('editor.richText.deleteColumn')} onClick={() => editor.chain().focus().deleteColumn().run()}>{t('editor.richText.deleteColumn')}</ToolbarButton><ToolbarButton label={t('editor.richText.deleteTable')} onClick={() => editor.chain().focus().deleteTable().run()}>{t('editor.richText.deleteTable')}</ToolbarButton></div>}
    <footer className={expanded ? "flex justify-between border-t border-border px-3 py-2 text-xs text-muted-foreground sticky bottom-0 shrink-0 bg-background" : "flex justify-between border-t border-border px-3 py-2 text-xs text-muted-foreground"}><span>{t('editor.richText.title')}</span><span>{t('editor.richText.wordsAndCharacters', { words: t('editor.richText.words', { count: state?.words ?? 0 }), characters: t('editor.fields.characters', { count: editor.getText().length }) })}</span></footer>
  </section>
  return presentEditor(editorSurface, !disabled)
}

function clipboardTextNodes(editor: Editor, text: string, mode: 'markdown' | 'table', tableShapeError: DashboardMessage): JSONContent[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const paragraph = (value: string): JSONContent => ({ type: 'paragraph', ...(value ? { content: [{ type: 'text', text: value }] } : {}) })
  if (mode === 'table') {
    const rows = lines.map(line => line.split('\t'))
    const width = rows[0]?.length ?? 0
    if (!editor.schema.nodes.table || width < 2 || width > 20 || rows.length > 100 || rows.some(row => row.length !== width)) {
      throw tableShapeError
    }
    return [{ type: 'table', content: rows.map((row, index) => ({ type: 'tableRow', content: row.map(value =>
      ({ type: index === 0 ? 'tableHeader' : 'tableCell', content: [paragraph(value)] })) })) }]
  }
  const nodes: JSONContent[] = []
  for (const line of lines) {
    const heading = /^(#{1,3}) +(.*)$/.exec(line)
    const quote = /^> +(.*)$/.exec(line)
    const bullet = /^[-*+] +(.*)$/.exec(line)
    const numbered = /^([1-9]\d{0,3})\. +(.*)$/.exec(line)
    if (heading && editor.schema.nodes.heading) {
      nodes.push({ ...paragraph(heading[2]!), type: 'heading', attrs: { level: heading[1]!.length } })
    } else if (quote && editor.schema.nodes.blockquote) {
      nodes.push({ type: 'blockquote', content: [paragraph(quote[1]!)] })
    } else if ((bullet && editor.schema.nodes.bulletList) || (numbered && editor.schema.nodes.orderedList)) {
      const type = bullet ? 'bulletList' : 'orderedList'
      const item = { type: 'listItem', content: [paragraph(bullet ? bullet[1]! : numbered![2]!)] }
      const previous = nodes.at(-1)
      if (previous?.type === type) previous.content!.push(item)
      else nodes.push({ type, content: [item], ...(numbered && !bullet ? { attrs: { start: Number(numbered[1]) } } : {}) })
    } else nodes.push(paragraph(line))
  }
  return nodes
}

function ToolbarButton({ label, active, disabled = false, onClick, children }: { label: string; active?: boolean | undefined; disabled?: boolean | undefined; onClick(): void; children: ReactNode }) {
  return <Tooltip content={label}><Button variant={active ? 'secondary' : 'ghost'} size="sm" aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick}>{children}</Button></Tooltip>
}

function ToolbarSeparator() {
  return <span className="mx-1 min-h-5 w-px self-stretch bg-border" role="separator" aria-orientation="vertical" />
}

function createCommands(extensions: Extensions, moduleCommands: readonly NonNullable<RichTextFeatureDefinition['slashCommands']>[number][], openImage: () => void, t: (key: string, options?: { level?: number; defaultValue?: string }) => string): Command[] {
  const available = new Set(extensions.map(extension => extension.name))
  const output: Command[] = [
    { id: 'paragraph', title: () => t('editor.richText.paragraph'), group: () => t('editor.richText.commandGroups.text'), keywords: ['text'], run: editor => editor.chain().focus().setParagraph().run() },
    { id: 'heading2', title: () => t('editor.richText.heading', { level: 2 }), group: () => t('editor.richText.commandGroups.text'), keywords: ['title'], run: editor => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { id: 'heading3', title: () => t('editor.richText.heading', { level: 3 }), group: () => t('editor.richText.commandGroups.text'), keywords: ['subtitle'], run: editor => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { id: 'bulletList', title: () => t('editor.richText.bulletList'), group: () => t('editor.richText.commandGroups.lists'), keywords: ['unordered'], run: editor => editor.chain().focus().toggleBulletList().run() },
    { id: 'orderedList', title: () => t('editor.richText.orderedList'), group: () => t('editor.richText.commandGroups.lists'), keywords: ['numbered'], run: editor => editor.chain().focus().toggleOrderedList().run() },
    { id: 'blockquote', title: () => t('editor.richText.quote'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['citation'], run: editor => editor.chain().focus().toggleBlockquote().run() },
    { id: 'horizontalRule', title: () => t('editor.richText.divider'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['rule'], run: editor => editor.chain().focus().setHorizontalRule().run() },
    { id: 'codeBlock', title: () => t('editor.richText.codeBlock'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['code'], run: editor => editor.chain().focus().toggleCodeBlock().run() },
  ]
  if (available.has('taskList')) output.push({ id: 'taskList', title: () => t('editor.richText.taskList'), group: () => t('editor.richText.commandGroups.lists'), keywords: ['checklist'], run: editor => editor.chain().focus().toggleTaskList().run() })
  if (available.has(MEDIA_IMAGE_NODE)) output.push({ id: 'mediaImage', title: () => t('editor.richText.slashCommands.image'), group: () => t('editor.richText.commandGroups.media'), keywords: ['asset', 'photo'], run: openImage })
  if (available.has('table')) output.push({ id: 'table', title: () => t('editor.richText.slashCommands.table'), group: () => t('editor.richText.commandGroups.structure'), keywords: ['grid'], run: editor => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() })
  for (const command of moduleCommands) output.push({
    id: command.messages?.title ?? command.title,
    title: () => command.messages ? t(command.messages.title, { defaultValue: command.title }) : command.title,
    group: () => command.messages?.group ? t(command.messages.group, { defaultValue: command.group }) : command.group,
    keywords: command.keywords ?? [],
    run: editor => command.command(editor),
  })
  return output
}

function createSlashExtension(commands: readonly Command[], language: import('i18next').i18n): Extension {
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
      }
      const render = (): void => {
        if (!popup || !current) return
        const items = matches(popup.dataset.query ?? '')
        active = Math.min(active, Math.max(items.length - 1, 0))
        popup.replaceChildren()
        if (!items.length) { const empty = document.createElement('span'); empty.textContent = language.t('editor.richText.noMatchingBlocks', { ns: 'dashboard' }); popup.append(empty); return }
        let previousGroup = ''
        items.forEach((item, index) => {
          if (item.group() !== previousGroup) { const group = document.createElement('small'); group.className = 'px-2 py-1 text-xs uppercase text-muted-foreground'; group.textContent = item.group(); popup!.append(group); previousGroup = item.group() }
          const button = document.createElement('button'); button.type = 'button'; button.className = 'w-full rounded-sm px-2 py-1.5 text-start text-sm text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-selected:bg-muted'; button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(index === active)); button.textContent = item.title()
          button.addEventListener('pointerdown', event => { event.preventDefault(); current?.(item) })
          popup!.append(button)
        })
      }
      return [Suggestion<Command, Command>({
        editor, char: '/', startOfLine: false, allowedPrefixes: [' ', '\n'],
        items: ({ query }) => matches(query),
        command: ({ editor: currentEditor, range, props }) => { currentEditor.chain().focus().deleteRange(range).run(); props.run(currentEditor) },
        render: () => ({
          onStart: props => { popup = document.createElement('div'); popup.className = 'z-[60] grid min-w-52 max-h-72 overflow-auto rounded-md border border-border bg-background p-1.5 shadow-md'; popup.setAttribute('role', 'listbox'); popup.dataset.query = props.query; current = props.command; render(); unmount = props.mount(popup); language.on('languageChanged', render) },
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

function countWords(value: string): number { return value.trim() ? value.trim().split(/\s+/u).length : 0 }

type SelectedBlock = { readonly id: string; readonly type: string; readonly from: number; readonly to: number; readonly previousSize?: number; readonly nextSize?: number; readonly canMoveUp: boolean; readonly canMoveDown: boolean }
function selectedBlock(editor: Editor): SelectedBlock | undefined {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    const id = node.attrs.id
    if (!node.isBlock || typeof id !== 'string' || !node.type.spec.attrs?.id) continue
    const parent = $from.node(depth - 1)
    const index = $from.index(depth - 1)
    const from = $from.before(depth)
    const previous = index > 0 ? parent.child(index - 1) : undefined
    const next = index < parent.childCount - 1 ? parent.child(index + 1) : undefined
    return { id, type: node.type.name, from, to: from + node.nodeSize, ...(previous ? { previousSize: previous.nodeSize } : {}), ...(next ? { nextSize: next.nodeSize } : {}), canMoveUp: Boolean(previous), canMoveDown: Boolean(next) }
  }
}
function moveBlock(editor: Editor, block: SelectedBlock, direction: -1 | 1): void {
  const node = editor.state.doc.nodeAt(block.from)
  if (!node) return
  const transaction = editor.state.tr.delete(block.from, block.to)
  const insertAt = direction < 0 ? block.from - (block.previousSize ?? 0) : block.from + (block.nextSize ?? 0)
  editor.view.dispatch(transaction.insert(insertAt, node).scrollIntoView())
  editor.commands.focus(insertAt + 1)
}
function duplicateBlock(editor: Editor, block: SelectedBlock): void {
  const node = editor.state.doc.nodeAt(block.from)
  if (!node) return
  editor.view.dispatch(editor.state.tr.insert(block.to, node).scrollIntoView())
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
    heading.focus({ preventScroll: true })
    heading.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    return document.activeElement === heading
  }} />
}
