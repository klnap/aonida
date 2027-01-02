import { SlugControl } from './slug-control.js'
import { EditorialActions } from './editorial-actions.js'
import { PresentationRelease } from '../../components/presentation-release.js'
import { createPortal } from 'react-dom'
import { Presentation, PresentationInspector, PreviewText, isPresentationShare } from '../../components/presentation.js'
import { EditorTitle, EditorTitleScope } from './editor-title.js'
import { ViewRegion } from '../view-regions.js'
import { Composer, FieldContent } from "../composer.js"
import { EditorState as FormScope, FieldState } from "../view-state.js"
import { dashboardActions } from 'aonida/contracts/dashboard'
import { GlossaryHints } from './glossary-hints.js'
import { FieldEditing, patchPaths } from './field-editing.js'
import { bindAutosaveSession, EditorRuleInspector, EditorRuleTrace, EditorSaveInspector, advanceOptionRequest, isCurrentOptionRequest, ruleObservations, saveObservations, autosaveInterval as intervalFor, refreshCommittedLocale, scheduleAutosave } from './autosave.js'
import { occurrencePath } from './occurrence-path.js'
import { useModelContributions, useOptionalModelContributions } from '../../extensions/model-contributions.js'
import { ExtensionPoint, InjectionZone, Slot } from '../../extensions/injection-zone.js'
import { ExtensionScope, TargetRendererContext } from '../../extensions/scope.js'
import { Page } from '../../layouts/page.js'
import { Icon } from '../../components/ui/icon.js'
import { queryPlaygroundOnly } from '../../navigation/query-playground-navigation.js'
import { creationTitle, displayValue, formatDate } from '../../components/dashboard-format.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { DashboardExtensionsContext } from '../../extensions/dashboard-actions.js'
import type { BlockIcon, JsonValue } from '@aonida/modules/browser'
import { DashboardMessageError, dashboardErrorMessage, fieldIssueMessage, message as uiMessage, messageText } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { LinkFieldControl } from '../fields/link-picker.js'
import { MarkdownPreview } from '../fields/markdown-preview.js'
import { createContext, Fragment, lazy, Suspense, use, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ContextType, ReactNode } from 'react'
import { Controller, FormProvider, useController, useFieldArray, useForm, useFormContext, useFormState, useWatch } from 'react-hook-form'
import type { Control, FieldValues, Path } from 'react-hook-form'
import { useBlocker, useLocation } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { bootstrapKey, useBootstrap } from '../../api/dashboard-queries.js'
import type { CommentTarget } from '@aonida/modules/comments/dashboard/comments/comments-drawer.js'
import type { CommentAnchor, CommentHighlight } from '@aonida/modules/browser'
import type { MappedDiscussionSelection } from '@aonida/modules/content/dashboard/rich-text-selection.js'
import { commentAnchorKey } from '@aonida/modules/browser'
import { icons } from '../../components/icons.js'
import { cn as clx } from 'tailwind-variants/merge'
import { Badge } from '../../components/ui/badge.js'
import { StatusBadge } from '../../components/status-badge.js'
import { Button } from '../../components/ui/button.js'
import { IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { InputGroup, InputGroupAddon, InputGroupInput } from '../../components/ui/input-group.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Popover } from '../../components/ui/popover.js'
import { Select } from "../../components/ui/select.js"
import { RadioGroup } from '../../components/ui/radio-group.js'
import { Combobox } from '../../components/ui/combobox.js'
import { Switch } from "../../components/ui/switch.js"
import { Tabs } from "../../components/ui/tabs.js"
import { Tooltip } from '../../components/ui/tooltip.js'
import { Container } from '../../components/ui/surface.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { Textarea } from '../../components/ui/textarea.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import type { AssetChoice } from '@aonida/modules/media/dashboard/media/media-picker.js'
import type { AssetUsage, UploadTransfer } from '@aonida/modules/browser'
import { ListMoveItems, moveListItem, moveListSelection, ReferenceGalleries, useListHistory, useListSelection } from '../../components/list-item-actions.js'
import type { ReferenceGallery } from '../../components/list-item-actions.js'
import type { DashboardClient } from '../../api/client.js'
import type { DashboardBootstrap, DashboardDocument, DashboardDocumentResult, DashboardField, DashboardModel } from 'aonida/contracts/dashboard'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { LocalizationVariant, LocalizationWorkspace, TranslationReviewState } from '@aonida/modules/browser'
import type { FieldIssue, ValidationIssue } from '@aonida/modules/browser'
import { comparisons, evaluateCondition, equalContent } from 'aonida/contracts/dashboard'
import { resolveDashboardText } from 'aonida/models/i18n'
import { EditorialGrid, EditorialGridCell } from '../../components/editorial-grid.js'
import { TranslationCell } from './translation-cell.js'
import { LocaleLabel, groupedLocales, localeName } from '../../components/locale-label.js'
import { allLocaleOption } from '../../workspace/locale-scope.js'
import { DocumentNavigation, EditorialFields, editorialField, mediaOccurrenceTargetMatches, nearestEditorialField, revealEditorialField, scheduleEditorialReveal } from './editorial-navigation.js'
import type { EditorialFilter, MediaOccurrenceDestination } from './editorial-navigation.js'
import type { RevisionChange, RevisionScope } from '@aonida/modules/content/dashboard/revision-review.js'
import { discardRecovery, listRecovery, recoveryChanges, recoveryScope, storeRecovery } from './draft-recovery.js'
import type { DraftRecovery } from './draft-recovery.js'
import { clearUploadTransfer, loadUploadTransfer, saveUploadTransfer, uploadRecoveryKey, uploadSourceFingerprint } from './upload-recovery.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { EditorialClipboardError, copyEditorialValue, duplicateDocumentValues, duplicateEditorialItems, pasteEditorialValue, prepareEditorialValue } from './editorial-clipboard.js'
import { useRichTextFeatureLoader, useRichTextFeatures } from '../../extensions/dashboard-views.js'
import { FieldError, FieldOptionalText } from '../../components/ui/field.js'
import { DocumentToolbar, DocumentStatus, PublicationAction, FieldActions, FieldLayout, editorialMenuDensity, RequiredFieldText } from './editorial-components.js'
import { visibleLanguages, useTranslationGridPreference, useWorkspacePreferences, workspacePreferenceScope } from '../../workspace/workspace-preferences.js'
import { useDashboardLayout } from '../../layouts/use-dashboard-layout.js'
import type { JsonEditorSession } from '../fields/json-field-editor.js'
import type { LayoutDefinition } from '../../layouts/types.js'
import { TableEditor, validateTableInput } from '../fields/table-editor.js'
import { EditorProvider, EditorStore, validateStandardSchema } from '../editor-api.js'
import type { EditorActions, EditorForm } from '../editor-api.js'

import { RelationshipPicker } from '../fields/relationship-picker.js'
import { ReorderableList } from '../../components/reorderable.js'

type EditorState = 'saved' | 'dirty' | 'saving' | 'failed' | 'conflict'
type EditorData = Record<string, unknown>
type ListRows = EditorData[]
type GalleryField = {
  label: string
  child: DashboardField
  scope: string
  rows(): ListRows
  replace(rows: ListRows): void
  append(row: EditorData): void
  available(): boolean
  accepts(rows: ListRows): boolean
  focus(): void
}
const GalleryFields = createContext<Readonly<{ current: Map<string, () => GalleryField> }> | null>(null)

function galleryAttachment(field: DashboardField): DashboardField | undefined {
  const child = field.fields?.[0]
  return field.type === 'array' && field.fields?.length === 1 && child?.type === 'assetUsage' && child.required &&
    child.relationTo && !child.admin?.condition && !child.rendererModule ? child : undefined
}
const IconFieldControl = lazy(() => import('../fields/icon-field-control.js').then(module => ({ default: module.IconFieldControl })))
const CodeFieldControl = lazy(() => import('../fields/code-field-control.js').then(module => ({ default: module.CodeFieldControl })))
const JsonFieldEditor = lazy(() => import('../fields/json-field-editor.js').then(module => ({ default: module.JsonFieldEditor })))
const MeasurementFieldControl = lazy(() => import('../fields/measurement-field-control.js').then(module => ({ default: module.MeasurementFieldControl })))
const TelephoneFieldControl = lazy(() => import('../fields/telephone-field-control.js').then(module => ({ default: module.TelephoneFieldControl })))
const ImageMapFieldControl = lazy(() => import('../fields/image-map-editor.js').then(module => ({ default: module.ImageMapFieldControl })))

type EditorTab = { id: string; label: string; description?: string; fields: readonly DashboardField[] }
const ActiveEditorTab = createContext(true)

const blockIconComponents = {
  text: icons.content.heading,
  media: icons.content.image,
  quote: icons.content.comments,
  code: icons.editor.code,
  link: icons.editor.link,
  document: icons.content.document,
} satisfies Record<BlockIcon, typeof icons.content.heading>

function BlockTypeIcon({ icon }: { icon?: BlockIcon | undefined }) {
  if (!icon) return null
  const Glyph = blockIconComponents[icon]
  return <span className="inline-grid size-6 shrink-0 place-items-center rounded-sm border border-ui-border-base bg-ui-bg-subtle"><Icon icon={Glyph} /></span>
}

function orderedFields(fields: readonly DashboardField[]): DashboardField[] {
  return fields.map((field, index) => ({ field, index })).sort((left, right) =>
    (left.field.admin?.order ?? left.index) - (right.field.admin?.order ?? right.index) || left.index - right.index,
  ).map(item => item.field)
}

function renderAdminFields(fields: readonly DashboardField[], renderField: (field: DashboardField) => ReactNode, level: 'h3' | 'h4' = 'h3',
  fieldKey: (field: DashboardField) => string = field => field.path): ReactNode[] {
  const groups: { key: string; section?: NonNullable<DashboardField['admin']>['section']; fields: DashboardField[] }[] = []
  for (const field of orderedFields(fields)) {
    const section = field.admin?.section
    if (!section) {
      groups.push({ key: `field:${fieldKey(field)}`, fields: [field] })
      continue
    }
    const previous = groups.at(-1)
    if (previous?.section?.id === section.id) {
      previous.fields.push(field)
    } else {
      groups.push({ key: `section:${section.id}:${fieldKey(field)}`, section, fields: [field] })
    }
  }
  return groups.map(group => {
    if (!group.section) return <Fragment key={group.key}>{group.fields.map(field => <Fragment key={fieldKey(field)}>{renderField(field)}</Fragment>)}</Fragment>
    const SectionHeading = level
    const headingId = `editor-section-${group.section.id}-${group.fields[0]?.path.replace(/[^A-Za-z0-9_-]/g, '-') ?? 'fields'}`
    return <section key={group.key} data-editorial-section data-editorial-outline-key={`section:${group.section.id}:${group.fields[0]?.path ?? ''}`}
      data-editorial-label={group.section.label} aria-labelledby={headingId}
      className="grid min-w-0 gap-3 [&:has([data-editorial-field]):not(:has([data-editorial-field]:not([hidden])))]:hidden">
      <details open className="group/section min-w-0">
        <summary className="cursor-pointer list-none rounded-md focus-visible:outline-2 focus-visible:outline-ui-border-interactive [&::-webkit-details-marker]:hidden">
          <SectionHeading id={headingId} className={clx('flex min-h-7 items-center gap-2 wrap-anywhere text-ui-fg-base', level === 'h3' ? 'h3-core' : 'text-sm')}>
            <Icon icon={icons.control.right} className="shrink-0 group-open/section:rotate-90" />
            {group.section.label}
          </SectionHeading>
        </summary>
        <div className="mt-3 grid min-w-0 gap-3">
          {group.section.description && <Text size="small" className="text-ui-fg-subtle">{group.section.description}</Text>}
          {group.fields.map(field => <Fragment key={fieldKey(field)}>{renderField(field)}</Fragment>)}
        </div>
      </details>
    </section>
  })
}

function editorTabs(model: DashboardModel, t: TFunction): EditorTab[] {
  const configured = model.admin?.tabs
  if (!configured?.length) return [{ id: '__all', label: '', fields: orderedFields(model.fields) }]
  const assigned = new Set(configured.flatMap(tab => tab.fields))
  const general = model.fields.filter(field => !assigned.has(field.name))
  return [
    ...(general.length ? [{ id: '__general', label: t('editor.document.tabs.general'), fields: orderedFields(general) }] : []),
    ...configured.map(tab => ({ id: tab.id, label: tab.label, ...(tab.description ? { description: tab.description } : {}),
      fields: orderedFields(tab.fields.flatMap(name => { const field = model.fields.find(candidate => candidate.name === name); return field ? [field] : [] })) })),
  ]
}

function tabHasValidationError(tab: EditorTab, errors: FieldValues): boolean {
  const roots = new Set(tab.fields.map(field => field.name))
  return collectFormErrorPaths(errors).some(path => {
    const scoped = path.replace(/^shared\./, '').replace(/^translations\.l\d+\./, '')
    return roots.has(scoped.split(/[.[{]/, 1)[0] ?? '')
  })
}

function SchemaFieldTabs({ model, active, onChange, errors, renderField }: {
  model: DashboardModel
  active: string
  onChange(id: string): void
  errors: FieldValues
  renderField(field: DashboardField): ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const tabs = useMemo(() => editorTabs(model, t), [model, t])
  const defaults = !model.admin?.tabs?.length ? model.admin?.layout?.length
    ? <FormFieldLayout model={model} fields={model.fields} renderField={renderField} />
    : <>{renderAdminFields(tabs[0]?.fields ?? [], renderField)}</>
   : <SchemaTabs model={model} tabs={tabs} active={active} onChange={onChange} errors={errors} renderField={renderField} />
  return <Composer fields={model.fields} renderField={renderField}>{defaults}</Composer>
}

function PresentationValue({ name, label, type }: { name: string; label: string; type: 'preview' | 'statistic' | 'badge' | 'progress' }) {
  const { control } = useFormContext()
  const value = useWatch({ control, name })
  if (value == null || !['string', 'number', 'boolean'].includes(typeof value)) return null
  return <div className="grid min-w-0 gap-1">
    <Text size="small" className="text-ui-fg-subtle">{label}</Text>
    {type === 'progress' ? <progress aria-label={label} max={100} value={Number(value)} className="w-full" /> :
      type === 'badge' ? <Badge>{String(value)}</Badge> :
      <output aria-label={label} className={type === 'statistic' ? 'text-xl font-medium tabular-nums' : 'whitespace-pre-wrap wrap-anywhere'}>{String(value)}</output>}
  </div>
}

function FormFieldLayout({ model, fields, renderField }: { model: DashboardModel; fields: readonly DashboardField[]; renderField(field: DashboardField): ReactNode }) {
  const { i18n } = useTranslation('dashboard')
  const extensions = useContext(DashboardExtensionsContext)
  const elements = model.admin?.layout ?? []
  const placed = new Set(elements.flatMap(element => element.type === 'row' ? element.fields : []))
  const aside = elements.filter(element => element.type === 'row' && element.aside)
  const primary = elements.filter(element => element.type !== 'row' || !element.aside)
  const renderElements = (items: typeof elements) => items.map(element => {
      if (element.type === 'row') {
        const columns = element.columns ?? element.fields.length as 2 | 3 | 4
        const className = element.fields.length === 1 ? 'grid-cols-1' : columns === 4 ? '@md:grid-cols-2 @3xl:grid-cols-4' : columns === 3 ? '@2xl:grid-cols-3' : '@md:grid-cols-2'
        const key = 'row:' + element.fields.join(':')
        const row = <div key={key} className={`grid min-w-0 items-start gap-3 ${className}`}>
          {element.fields.map(name => { const field = fields.find(candidate => candidate.name === name); return field ? <Fragment key={field.path}>{renderField(field)}</Fragment> : null })}
        </div>
        const legend = resolveDashboardText(element.legend, i18n.language)
        if (!legend) return row
        return element.collapsible
          ? <details key={key} open className="min-w-0"><summary className="mb-2 cursor-pointer font-medium">{legend}</summary>{row}</details>
          : <fieldset key={key} className="min-w-0"><legend className="mb-2 font-medium">{legend}</legend>{row}</fieldset>
      }
      if ('field' in element) {
        const source = fields.find(field => field.name === element.field && !field.sensitive)
        return source ? <PresentationValue key={element.id} name={source.name} type={element.type}
          label={resolveDashboardText(element.label, i18n.language) ?? element.id} /> : null
      }
      if (element.type === 'heading') return <section key={element.id} className="grid gap-1" aria-labelledby={`form-layout-${element.id}`}>
        <Heading id={`form-layout-${element.id}`} level="h3">{resolveDashboardText(element.dashboardText?.label, i18n.language) ?? element.label}</Heading>
        {(resolveDashboardText(element.dashboardText?.description, i18n.language) ?? element.description) && <Text size="small" className="text-ui-fg-subtle">{resolveDashboardText(element.dashboardText?.description, i18n.language) ?? element.description}</Text>}
      </section>
      if (element.type === 'divider') return <hr key={element.id} className="border-ui-border-base" />
      if (element.type === 'notice') {
        const title = resolveDashboardText(element.dashboardText?.title, i18n.language) ?? element.title
        const body = resolveDashboardText(element.dashboardText?.body, i18n.language) ?? element.body
        const tone = element.tone === 'warning' ? 'border-amber-500/40 bg-amber-500/5' : element.tone === 'success' ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-ui-border-base bg-ui-bg-subtle/40'
        return <aside key={element.id} role="note" className={`grid gap-1 rounded-md border p-3 ${tone}`}><Text size="small" className="font-medium">{title}</Text><Text size="small" className="text-ui-fg-subtle">{body}</Text></aside>
      }
      const [moduleId, slotId] = element.extension.split('.')
      const Extension = extensions.find(extension => extension.id === moduleId)?.formLayouts?.find(slot => slot.id === slotId)?.component
      return Extension ? <Extension key={element.id} {...(element.props === undefined ? {} : { props: element.props })} /> : null
    })
  return <div className="@container min-w-0">
    <div className={aside.length ? 'grid items-start gap-6 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : undefined}>
      <div className="@container grid min-w-0 gap-4">
        {renderElements(primary)}
        {renderAdminFields(orderedFields(fields.filter(field => !placed.has(field.name))), renderField)}
      </div>
      {aside.length > 0 && <aside className="@container grid min-w-0 gap-4">{renderElements(aside)}</aside>}
    </div>
  </div>
}

function layoutKey(value: string): string {
  return `x-${Array.from(value, character => character.codePointAt(0)!.toString(16)).join('-') || 'empty'}`
}

function SchemaTabs({ model, tabs, active, onChange, errors, renderField }: {
  model: DashboardModel
  tabs: readonly EditorTab[]
  active: string
  onChange(id: string): void
  errors: FieldValues
  renderField(field: DashboardField): ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const bootstrap = useBootstrap()
  const configurableTabs = useMemo(() => tabs.slice(0, 200), [tabs])
  const definition = useMemo<LayoutDefinition>(() => ({
    id: `content.${layoutKey(model.id)}.document-tabs`,
    zones: [{ id: 'main' }],
    entries: configurableTabs.map(tab => ({ id: `tab.${layoutKey(tab.id)}`, zone: 'main', required: true })),
  }), [model.id, configurableTabs])
  const layout = useDashboardLayout(definition, bootstrap.data?.workspaceIdentity, bootstrap.data?.recoveryIdentity,
    entry => tabs.find(tab => `tab.${layoutKey(tab.id)}` === entry.id)?.label ?? entry.id)
  const orderedTabs = layout.resolved.zones.main?.flatMap(entry => {
    const tab = configurableTabs.find(candidate => `tab.${layoutKey(candidate.id)}` === entry.id)
    return tab ? [tab] : []
  }) ?? configurableTabs
  const triggerOrder = [...orderedTabs, ...tabs.slice(configurableTabs.length)]
  const activeId = tabs.some(tab => tab.id === active) ? active : tabs[0]?.id
  return <div className="grid min-w-0 gap-2">
    {layout.editor}
    <Tabs value={activeId} orientation="horizontal" onValueChange={onChange} className="min-w-0 flex-col">
      <ExtensionPoint name="editor.tabs"><Tabs.List className="w-full max-w-full overflow-x-auto">
        {triggerOrder.map(tab => {
          const invalid = tabHasValidationError(tab, errors)
          return <Tabs.Trigger key={tab.id} value={tab.id} aria-label={invalid ? t('editor.document.tabs.invalidLabel', { tab: tab.label }) : tab.label}>
            {tab.label}{invalid && <Badge className="ms-2" aria-hidden="true">!</Badge>}
          </Tabs.Trigger>
        })}
      </Tabs.List></ExtensionPoint>
      {tabs.map(tab => <Tabs.Content key={tab.id} value={tab.id} forceMount data-editorial-tab-panel={tab.id}
        data-editorial-outline-key={`tab:${tab.id}`} data-editorial-label={tab.label} className="min-w-0 pt-4">
        <ActiveEditorTab.Provider value={tab.id === activeId}>
          {tab.description && <Text size="small" className="mb-3 text-ui-fg-subtle">{tab.description}</Text>}
          {renderAdminFields(tab.fields, renderField)}
        </ActiveEditorTab.Provider>
      </Tabs.Content>)}
    </Tabs>
  </div>
}

// Keep the editor's unsaved values intact if the server rejects an optimistic preview.
function DraftPreview({ state, acknowledged, children }: {
  state: EditorState
  acknowledged: { current: EditorData }
  children: ReactNode
}) {
  const preview = useContext(PreviewText)
  const pending = useRef(new Map<string, string>())
  useEffect(() => {
    if (!preview || (state !== 'saved' && state !== 'failed' && state !== 'conflict')) return
    for (const [field, path] of pending.current) {
      const confirmed = valueAt(acknowledged.current, path)
      preview(field, typeof confirmed === 'string' ? confirmed : '', true)
    }
    if (state === 'saved') pending.current.clear()
  }, [state, acknowledged])

  return <PreviewText.Provider value={(field, value, _, path) => {
    pending.current.set(field, path ?? field)
    preview?.(field, value)
  }}>{children}</PreviewText.Provider>
}

export function DocumentEditor(props: {
  readonly model: DashboardModel
  readonly client: DashboardClient
  readonly document: DashboardDocument
  readonly locale?: string | undefined
  readonly parentId?: string | null | undefined
  readonly readOnly: boolean
  readonly canEdit?: boolean
  readonly resetKey?: number | undefined
  readonly singleton?: boolean | undefined
  readonly recoveryIdentity?: string | undefined
  readonly preferenceIdentity?: string | undefined
  readonly commentsEnabled?: boolean | undefined
  readonly fieldLinkBase?: string | undefined
  readonly titleNavigation?: ReactNode
  readonly assetPreview?: ReactNode
  renderHistory?: ((busy: boolean) => ReactNode) | undefined
  renderOverflow?: ((options: { busy: boolean; unpublish(locale: string): Promise<void>; revealField(key: string): void; copyMissing?(): void; duplicateDraft?(): Promise<void>; registerActions?: ((actions: Partial<EditorActions>) => void) | undefined; review?: ((opener: HTMLElement | null) => void) | undefined }) => ReactNode) | undefined
  readonly workspace?: LocalizationWorkspace | undefined
  readonly allLocales?: boolean | undefined
  readonly localeMetadata?: DashboardBootstrap['localeMetadata']
  readonly coverage?: LocalizationVariant | undefined
  onLocalizationSaved?(): void
  readonly renderLocalizationValue?: ((field: DashboardField, value: unknown, locale?: string) => ReactNode) | undefined
  onUnpublishLocale?(locale: string, getVersion: () => number): Promise<number | undefined>
  onOpenLocale?(locale: string): void
  onOpenCreatedTranslation?(locale: string): Promise<void>
  readonly onFieldHistory?: ((path: string, localized: boolean, locale?: string, identity?: readonly string[]) => void) | undefined
  onDocument(document: DashboardDocument): void
  onOpenPresentationDocument?(model: string, documentId: string, locale: string): void
  onDuplicateDraft?(document: DashboardDocument): void | Promise<void>
  readonly canPublish?: boolean
  readonly onRevisionRestored?: (document?: DashboardDocument) => Promise<void>
  onPublish?(getVersion: () => number, scope?: string): Promise<boolean>
  onFlushReady?(flush: () => Promise<DashboardDocument>): void
  onCloseGuard?: ((guard: () => Promise<boolean>) => void) | undefined
  onRestoreReady?(restore: <T>(run: (saved: DashboardDocument) => Promise<T>) => Promise<T>): void
  onRestoreFieldReady?(restore: (path: readonly string[], locale: string | undefined, value: unknown) => Promise<void>): void
  onVersionReady?(setVersion: (version: number, document?: DashboardDocument) => void): void
}) {
  const { integrityFieldKey, ConflictResolution, revisionChanges, revisionScopes, revisionValue, workspaceValues } = useModelContributions('content')
  const { CommentsDrawer, commentQueryKey, documentCommentTarget, parseCommentLink } = useModelContributions('comments')
  const { t, i18n } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const [fieldFailures, setFieldFailures] = useState<ReadonlyMap<string, FieldIssue | DashboardRequestError>>(() => new Map())
  const isMultilingual = Boolean(props.workspace)
  const queryClient = useQueryClient()
  const schema = queryClient.getQueryData<DashboardBootstrap>(bootstrapKey)
  const recoveryModel = schema?.models.find(model => model.id === props.model.id) ?? props.model
  const editingDisabled = props.readOnly || props.canEdit === false
  const inspector = useContext(PresentationInspector)
  const [presentationOpen, setPresentationOpen] = useState(false)
  const initialValues = useMemo(() => props.workspace ? {
    shared: props.workspace.shared ?? {},
    translations: Object.fromEntries(props.workspace.locales.map((item, index) => [`l${index}`, item.values ?? {}])),
  } : documentData(recoveryModel, props.document), [recoveryModel, props.document.id, props.document.localeId, props.resetKey, isMultilingual])
  const form = useForm<FieldValues>({ defaultValues: initialValues, mode: 'onSubmit' })
  const { errors: editorErrors, isDirty: formDirty, isValid: formValid } = useFormState({ control: form.control })
  const invalidJsonPending = hasUnparsedField(editorErrors)
  const galleries = useRef(new Map<string, () => GalleryField>())
  const referenceGalleries = useRef(new Map<string, () => ReferenceGallery | undefined>())
  const prompt = useDashboardPrompt()
  const richTextFeatures = useRichTextFeatures()
  const loadRichTextFeatures = useRichTextFeatureLoader()
  const [state, setState] = useState<EditorState>('saved')
  const [saveMessage, setMessage] = useState<{ kind: 'newer' } | { kind: 'error'; error: unknown; scope?: string | null }>()
  const message = saveMessage?.kind === 'newer' ? t('editor.document.newerVersion') : saveMessage?.kind === 'error'
    ? saveMessage.scope === undefined ? dashboardErrorMessage(t, saveMessage.error) : t('editor.document.scopedSaveError', {
      scope: saveMessage.scope ? localeName(saveMessage.scope, props.localeMetadata) : t('editor.document.sharedFields'),
      message: dashboardErrorMessage(t, saveMessage.error),
    }) : undefined
  const [issues, setIssues] = useState<readonly FieldIssue[]>([])
  const saveErrorPaths = useRef(new Set<string>())
  const publicationErrorPaths = useRef<string[]>([])
  const [publishing, setPublishing] = useState(false)
  const [publicationDenied, setPublicationDenied] = useState(false)
  const [blockedPublication, setBlockedPublication] = useState<{ scopes: ReadonlySet<string | undefined>; version: number }>()
  const formElement = useRef<HTMLFormElement>(null)
  const historyEpoch = useRef(0)
  const rowIdentities = useRef(new Map<string, string>())
  const navigationTrigger = useRef<HTMLButtonElement>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const reviewOpener = useRef<HTMLElement | null>(null)
  const [recoveryRecords, setRecoveryRecords] = useState<DraftRecovery[]>([])
  const [recoveryOwner, setRecoveryOwner] = useState<string>()
  const [selectedRecovery, setRecoveryRecord] = useState<DraftRecovery>()
  const autosaveInterval = intervalFor(props.model)
  const recoveryEligible = Boolean(props.recoveryIdentity && !props.readOnly && props.model.publishing)
  const recoveryAvailable = recoveryEligible && recoveryOwner === props.recoveryIdentity
  const recoveryRecord = recoveryAvailable ? selectedRecovery : undefined
  const [recoveryWarning, setRecoveryWarning] = useState(false)
  const recoveryRefresh = useRef<() => void>(() => undefined)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [conflictRound, setConflictRound] = useState(0)
  const reviewedValues = useRef<EditorData | undefined>(undefined)
  const rememberReviewedValues = useCallback((value: EditorData) => { reviewedValues.current = value }, [])
  const preferenceScope = workspacePreferenceScope(props.client.recoveryEndpoint, props.preferenceIdentity ?? props.recoveryIdentity)
  const preferences = useWorkspacePreferences(preferenceScope)
  const navigationOpen = preferences.outlineOpen ?? false
  const [copyMissingOpen, setCopyMissingOpen] = useState(false)
  const [copyMissingSource, setCopyMissingSource] = useState(props.workspace?.sourceLocale ?? props.workspace?.locales.find(item => item.values !== null)?.locale ?? '')
  const [copyMissingTarget, setCopyMissingTarget] = useState(props.workspace?.locales.find(item => item.locale !== props.workspace?.sourceLocale)?.locale ?? '')
  const [copyMissingBusy, setCopyMissingBusy] = useState(false)
  const copyMissingInFlight = useRef(false)
  const [duplicateInitialValues, setDuplicateInitialValues] = useState<{ locale?: string | undefined; data: EditorData }>()
  const [filters, setFilters] = useState<WorkspaceFilters>(defaultWorkspaceFilters)
  const editorialFilter = filters.fields ?? 'all'
  const setEditorialFilter = (fields: EditorialFilter) => setFilters(previous => ({ ...previous, fields }))
  const [fieldDestination, setFieldDestination] = useState<{ key: string; mediaTarget?: MediaOccurrenceDestination }>()
  const [activeField, setActiveField] = useState<string>()
  const [activeTab, setActiveTab] = useState(props.model.admin?.tabs?.[0]?.id ?? '__general')
  const hash = useLocation({ select: ({ href }) => {
    // The router's parsed hash decodes some characters but keeps encoded JSON punctuation.
    const start = href.indexOf('#')
    return start === -1 ? '' : href.slice(start + 1)
  } })
  useEffect(() => {
    if (props.onCloseGuard || !hash.startsWith('field=')) return
    try {
      setFilters(defaultWorkspaceFilters)
      const parameters = new URLSearchParams(hash)
      const identity: unknown = JSON.parse(parameters.get('field') ?? '')
      if (!Array.isArray(identity) || identity.length < 2 ||
          (identity[0] !== null && typeof identity[0] !== 'string') ||
          !identity.slice(1).every(part => typeof part === 'string' && part.length > 0)) {
        throw new Error('Invalid field identity')
      }
      let mediaTarget: MediaOccurrenceDestination | undefined
      const encodedMedia = parameters.get('media')
      if (encodedMedia !== null) {
        const target: unknown = JSON.parse(encodedMedia)
        if (!Array.isArray(target) || target.length !== 3 ||
            !target.every(part => typeof part === 'string' && part.length > 0 && part.length <= 160) ||
            (target[2] !== 'asset' && target[2] !== 'poster')) throw new Error('Invalid media target')
        mediaTarget = { model: target[0] as string, id: target[1] as string, kind: target[2] }
      }
      const key = JSON.stringify(identity)
      const target = formElement.current && (editorialField(formElement.current, key) ?? nearestEditorialField(formElement.current, key))
      const tab = target?.closest<HTMLElement>('[data-editorial-tab-panel]')?.dataset.editorialTabPanel
      if (tab) setActiveTab(tab)
      setFieldDestination({ key, ...(mediaTarget ? { mediaTarget } : {}) })
    } catch { dashboardToast.info(uiMessage('editor.document.invalidFieldLink')) }
  }, [hash, props.document.id, props.onCloseGuard])
  useEffect(() => {
    if (!fieldDestination) return
    if (navigationOpen && !window.matchMedia('(min-width: 80rem)').matches) {
      preferences.setOutlineOpen(false)
      return
    }
    const reveal = () => {
      const root = formElement.current
      const field = root && editorialField(root, fieldDestination.key)
      const mediaMatches = !fieldDestination.mediaTarget || field && mediaOccurrenceTargetMatches(field, fieldDestination.mediaTarget)
      if (field && mediaMatches && revealEditorialField(field)) setActiveField(fieldDestination.key)
      else {
        const fallback = root && nearestEditorialField(root, fieldDestination.key)
        const fallbackTab = fallback?.closest<HTMLElement>('[data-editorial-tab-panel]')?.dataset.editorialTabPanel
        if (fallbackTab && fallbackTab !== activeTab) {
          setActiveTab(fallbackTab)
          return
        }
        if (fieldDestination.mediaTarget) dashboardToast.info(uiMessage('editor.document.unavailableField'))
        if (fallback && revealEditorialField(fallback, 'center', 'container')) {
          setActiveField(fallback.dataset.editorialField)
        } else if (!fieldDestination.mediaTarget) dashboardToast.info(uiMessage('editor.document.unavailableField'))
      }
      setFieldDestination(undefined)
    }
    return scheduleEditorialReveal(formElement.current, fieldDestination.key, reveal)
  }, [fieldDestination, navigationOpen, activeTab])
  const openField = (key: string, keepOutlineOpen = false) => {
    let targetLocale: string | undefined
    try {
      const identity: unknown = JSON.parse(key)
      if (Array.isArray(identity) && typeof identity[0] === 'string') targetLocale = identity[0]
    } catch { /* Invalid field identities are handled by the reveal fallback. */ }
    setFilters(previous => ({ ...defaultWorkspaceFilters,
      hiddenLocales: targetLocale ? new Set([...previous.hiddenLocales].filter(locale => locale !== targetLocale)) : previous.hiddenLocales }))
    const target = formElement.current && editorialField(formElement.current, key)
    const tab = target?.closest<HTMLElement>('[data-editorial-tab-panel]')?.dataset.editorialTabPanel
    if (tab) setActiveTab(tab)
    preferences.setOutlineOpen(keepOutlineOpen)
    setFieldDestination({ key })
  }
  const copyMissingLocalizedValues = async () => {
    const workspace = props.workspace
    if (!workspace || !props.allLocales || editingDisabled || publishing || copyMissingInFlight.current || !copyMissingSource || !copyMissingTarget || copyMissingSource === copyMissingTarget) return
    const sourceIndex = workspace.locales.findIndex(item => item.locale === copyMissingSource)
    const targetIndex = workspace.locales.findIndex(item => item.locale === copyMissingTarget)
    if (sourceIndex < 0 || targetIndex < 0) return
    const pending: { field: DashboardField; source: unknown; sourceName: string; targetName: string; target: unknown }[] = []
    const collect = (fields: readonly DashboardField[], prefix = '') => {
      for (const field of fields) {
        const path = prefix ? `${prefix}.${field.name}` : field.name
        if (field.type === 'group') {
          collect(field.fields ?? [], path)
        } else if (field.localized) {
          const sourceName = `translations.l${sourceIndex}.${path}`
          const targetName = `translations.l${targetIndex}.${path}`
          const source = form.getValues(sourceName)
          const target = form.getValues(targetName)
          const sourceStored = valueAt(workspace.locales[sourceIndex]!.values, path)
          const targetStored = valueAt(workspace.locales[targetIndex]!.values, path)
          const sourceChanged = form.getFieldState(sourceName as Path<FieldValues>).isDirty
          const targetChanged = form.getFieldState(targetName as Path<FieldValues>).isDirty
          if ((sourceStored !== undefined || sourceChanged) && meaningfulValue(field, source) &&
            !meaningfulValue(field, targetStored) && !meaningfulValue(field, target) && !targetChanged) {
            pending.push({ field, source: structuredClone(source), sourceName, targetName, target: structuredClone(target) })
          }
        }
      }
    }
    collect(props.model.fields)
    if (!pending.length) { dashboardToast.info(uiMessage('localization.noMissingValues')); return }
    copyMissingInFlight.current = true
    setCopyMissingBusy(true)
    try {
      const prepared = await Promise.all(pending.map(async item => {
        if (hasUnparsedField({ field: form.getFieldState(item.sourceName as Path<FieldValues>).error })) throw new DashboardMessageError('validation.invalidJson')
        return withTemporaryStructureIds(item.field, await prepareEditorialValue(item.field, item.source, { features: richTextFeatures, loadFeatures: loadRichTextFeatures }))
      }))
      if (!mounted.current || propsRef.current.document.id !== workspace.id) return
      if (pending.some(item => stable(form.getValues(item.sourceName)) !== stable(item.source) ||
        stable(form.getValues(item.targetName)) !== stable(item.target) || form.getFieldState(item.targetName as Path<FieldValues>).isDirty)) {
        dashboardToast.info(uiMessage('localization.copyTargetChanged'))
        return
      }
      pending.forEach((item, index) => form.setValue(item.targetName, prepared[index], { shouldDirty: true, shouldValidate: true }))
      dashboardToast.success(uiMessage('localization.missingValuesCopied', { count: pending.length, source: localeName(copyMissingSource, props.localeMetadata), target: localeName(copyMissingTarget, props.localeMetadata) }))
      setCopyMissingOpen(false)
    } catch (error) {
      if (mounted.current) dashboardToast.error(error instanceof EditorialClipboardError ? uiMessage(`editor.document.clipboard.${error.reason}`) : new Error(dashboardErrorMessage(t, error)))
    } finally {
      copyMissingInFlight.current = false
      if (mounted.current) setCopyMissingBusy(false)
    }
  }
  const [reveal, setReveal] = useState<{ path: string }>()
  useEffect(() => {
    if (!reveal) return
    const frame = requestAnimationFrame(() => {
      const field = [...(formElement.current?.querySelectorAll<HTMLElement>('[data-editorial-form-path]') ?? [])]
        .find(candidate => candidate.dataset.editorialFormPath === reveal.path)
      const key = field?.dataset.editorialField
      if (key) openField(key)
      else revealInvalidField(reveal.path, form.setFocus, 'center', formElement.current)
    })
    return () => cancelAnimationFrame(frame)
  }, [reveal, form.setFocus])
  const [commentContext, setCommentContext] = useState<CommentTarget | null>(null)
  const commentOpener = useRef<HTMLElement | null>(null)
  const commentStage: 'draft' | 'published' = props.readOnly ? 'published' : 'draft'
  const commentIdentity = { model: props.model.id, documentId: props.document.id, stage: commentStage, locale: props.locale } as const
  const commentSession = JSON.stringify([schema?.workspaceIdentity, props.recoveryIdentity, props.model.id, props.document.id, commentStage])
  const commentSelectionScope = JSON.stringify([commentSession, props.resetKey, props.locale])
  useEffect(() => {
    if (!props.commentsEnabled || props.onCloseGuard) return
    const message = parseCommentLink(hash)
    if (message) {
      commentOpener.current = null
      setCommentContext({ anchor: message.anchor ?? documentCommentTarget.anchor, message })
    } else setCommentContext(context => context?.message ? null : context)
  }, [hash, props.document.id, props.commentsEnabled, props.onCloseGuard])
  const commentCounts = useQuery({
    queryKey: [...commentQueryKey(commentIdentity), 'counts', commentIdentity.locale],
    enabled: Boolean(props.commentsEnabled),
    queryFn: ({ signal }) => props.client.commentCounts(commentIdentity.model, commentIdentity.documentId, commentStage, signal, commentIdentity.locale),
  })
  const openThreadCount = commentCounts.data?.total ?? 0
  const openComments = (target: CommentTarget, opener: HTMLElement | null) => {
    commentOpener.current = opener
    setCommentContext(target)
  }
  const highlights = useQuery({
    queryKey: [...commentQueryKey(commentIdentity), 'selections', commentSelectionScope],
    enabled: Boolean(props.commentsEnabled),
    queryFn: ({ signal }) => props.client.commentHighlights(commentIdentity.model, commentIdentity.documentId, commentStage, signal, commentIdentity.locale),
  })
  const currentCommentSelections = useMemo(() => highlights.isError ? [] :
    (highlights.data ?? []).filter(({ range }) => range.sourceVersion === props.document.version || state === 'saving'),
  [highlights.data, highlights.isError, props.document.version, state])
  const fieldComments = props.commentsEnabled
    ? { counts: commentCounts.data?.fields ?? {}, open: openComments, workspace: isMultilingual, selections: currentCommentSelections,
        mapSelections: (anchor: FieldCommentAnchor, mappings: readonly MappedDiscussionSelection[], value: unknown) => {
          const key = commentAnchorKey(anchor)
          if (mappings.length) selectionMappings.current.set(key, { anchor, mappings, value })
          else selectionMappings.current.delete(key)
        } } : undefined
  const { errors: fieldErrors } = useFormState({ control: form.control })
  const unparsed = hasUnparsedField(fieldErrors)
  const lifecycleInFlight = useRef(false)
  const acknowledged = useRef<EditorData>(structuredClone(initialValues))
  const existingLocales = useRef(new Set(props.workspace?.locales.filter(item => item.values !== null).map(item => item.locale)))
  const version = useRef(props.document.version ?? 1)
  const selectionMappings = useRef<DiscussionMappingSnapshot>(new Map())
  useEffect(() => { selectionMappings.current.clear() }, [commentSelectionScope])
  const trace = useMemo(() => import.meta.env?.DEV ? saveObservations() : undefined, [props.resetKey])
  const registerTrace = EditorSaveInspector ? use(EditorSaveInspector) : null
  useEffect(() => trace && registerTrace ? registerTrace(trace) : undefined, [registerTrace, trace])
  const ruleTrace = useMemo(() => import.meta.env?.DEV ? ruleObservations() : undefined, [props.resetKey])
  const registerRuleTrace = EditorRuleInspector ? use(EditorRuleInspector) : null
  useEffect(() => ruleTrace && registerRuleTrace ? registerRuleTrace(ruleTrace) : undefined, [registerRuleTrace, ruleTrace])
  const conflictDetected = useRef(false)
  const unconfirmed = useRef(false)
  const applyingIdentity = useRef(false)
  const saved = useRef(stable(initialValues))
  const retryAutosave = useRef(false)
  // While a write is in flight, RHF owns the next edit. Snapshot once after
  // acknowledgement so newly assigned row identities are included as well.
  const pending = useRef<EditorData | 'latest' | undefined>(undefined)
  const pendingSelectionMappings = useRef<DiscussionMappingSnapshot | undefined>(undefined)
  const activeSave = useRef<Promise<DashboardDocument> | null>(null)
  const latestDocument = useRef(props.document)
  const propsRef = useRef(props)
  propsRef.current = props
  const timer = useRef({ current: undefined as number | undefined, deadline: undefined as number | undefined }).current
  const mounted = useRef(true)
  const saveSession = useRef<AbortSignal | undefined>(undefined)

  const editing = useRef(new Map<string, FieldEditing>())
  const [participants, setParticipants] = useState<readonly { id: string; name: string }[]>([])
  const releaseEditing = useCallback(async () => {
    const active = [...editing.current.values()]
    editing.current.clear()
    if (active.length && mounted.current) setParticipants([])
    await Promise.all(active.map(item => item.close()))
  }, [])
  useEffect(() => {
    const leave = () => { void releaseEditing() }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [releaseEditing, props.document.id, props.resetKey])
  const leaseFailure = useCallback((error: unknown) => {
    if (!mounted.current || activeSave.current) return
    conflictDetected.current = true
    setState('conflict')
    setMessage({ kind: 'error', error })
  }, [])
  const editProof = useCallback((patch: EditorData, locale?: string) => {
    const current = propsRef.current
    if (current.model.upload) return undefined
    const paths = patchPaths(current.model.fields, patch)
    if (!paths.length) return undefined
    let editor = editing.current.get(locale ?? '')
    if (!editor) {
      editor = new FieldEditing(current.client, current.model.id, current.document.id, locale, setParticipants, leaseFailure)
      editing.current.set(locale ?? '', editor)
    }
    return editor.proof(paths)
  }, [leaseFailure])

  const loadRevisionSource = (stage: 'draft' | 'published', signal?: AbortSignal) => {
    const { client, model, document, locale, workspace } = propsRef.current
    const request = model.singleton
      ? client.getSingleton(model.id, locale, signal, stage, Boolean(workspace))
      : client.getDocument(model.id, document.id, locale, signal, stage, Boolean(workspace))
    return request.catch(error => {
      if (stage === 'published' && error instanceof DashboardRequestError && error.status === 404) return null
      throw error
    })
  }
  const published = useQuery({
    queryKey: ['dashboard', 'revision-review', props.model.id, props.document.id, props.locale, props.document.version],
    queryFn: ({ signal }) => loadRevisionSource('published', signal),
    enabled: !props.readOnly && props.model.publishing && (reviewOpen || editorialFilter === 'modified'),
    staleTime: 0,
  })
  const remoteDraft = useQuery({
    queryKey: ['dashboard', 'conflict-draft', props.model.id, props.document.id, props.locale, conflictRound],
    queryFn: ({ signal }) => loadRevisionSource('draft', signal),
    enabled: conflictOpen || Boolean(recoveryRecord),
    staleTime: 0,
  })
  const publishedValues = useMemo(() => props.workspace
    ? workspaceValues(props.workspace, published.data?.workspace)
    : published.data?.document ?? {}, [props.workspace, published.data])
  const reviewScopes = useMemo(() => revisionScopes(props.workspace, props.locale, props.allLocales === true),
    [props.workspace, props.locale, props.allLocales])

  useEffect(() => {
    mounted.current = true
    const session = bindAutosaveSession(timer, () => {
      mounted.current = false
      pending.current = undefined
      pendingSelectionMappings.current = undefined
      retryAutosave.current = false
    })
    saveSession.current = session.signal
    return session.close
  }, [timer])

  useEffect(() => {
    historyEpoch.current++
    rowIdentities.current.clear()
    form.reset(initialValues)
    version.current = props.document.version ?? 1
    saved.current = stable(initialValues)
    acknowledged.current = structuredClone(initialValues)
    existingLocales.current = new Set(props.workspace?.locales.filter(item => item.values !== null).map(item => item.locale))
    publicationErrorPaths.current = []
    saveErrorPaths.current.clear()
    setFieldFailures(new Map())
    setIssues([])
    latestDocument.current = props.document
    pending.current = undefined
    pendingSelectionMappings.current = undefined
    conflictDetected.current = false
    unconfirmed.current = false
    setState('saved')
    setMessage(undefined)
  }, [props.resetKey])

  useEffect(() => {
    if (props.document.version === undefined || props.document.version <= version.current) return
    if (editingDisabled || conflictDetected.current || activeSave.current || lifecycleInFlight.current) return
    if (unconfirmed.current || stable(form.getValues()) !== saved.current || pending.current) {
      conflictDetected.current = true
      unconfirmed.current = true
      if (timer.current) window.clearTimeout(timer.current)
      timer.current = undefined
      trace?.record('newer', version.current)
      setState('conflict')
      setMessage({ kind: 'newer' })
      return
    }
    if (props.workspace) {
      applyingIdentity.current = true
      try {
        const updated = { shared: props.workspace.shared ?? {}, translations: Object.fromEntries(props.workspace.locales.map((item, index) => [`l${index}`, item.values ?? {}])) }
        acknowledged.current = structuredClone(updated)
        saved.current = stable(updated)
        existingLocales.current = new Set(props.workspace.locales.filter(item => item.values !== null).map(item => item.locale))
        historyEpoch.current++
        rowIdentities.current.clear()
        form.reset(updated)
      } finally { applyingIdentity.current = false }
    } else {
      const updated = documentData(props.model, props.document)
      applyingIdentity.current = true
      try {
        acknowledged.current = structuredClone(updated)
        saved.current = stable(updated)
        historyEpoch.current++
        rowIdentities.current.clear()
        form.reset(updated)
      } finally { applyingIdentity.current = false }
    }
    version.current = props.document.version
    latestDocument.current = props.document
  }, [props.document, form])

  const save = useCallback(async (data: EditorData, autosave = false): Promise<DashboardDocument> => {
    const session = saveSession.current
    if (!session) throw new DashboardMessageError('errors.methodUnavailable')
    session.throwIfAborted()
    if (propsRef.current.readOnly || propsRef.current.canEdit === false) throw new DashboardMessageError('errors.methodUnavailable')
    if (conflictDetected.current) throw new DashboardMessageError('editor.document.conflictBeforeSave')
    if (!Number.isSafeInteger(latestDocument.current.version)) throw new DashboardMessageError('editor.document.scopeReloadFailed')
    if (hasUnparsedField(form.formState.errors)) {
      const error = new DashboardMessageError('editor.document.fixFieldsBeforeSave')
      setState('failed')
      setMessage({ kind: 'error', error })
      throw error
    }
    if (activeSave.current) {
      trace?.record('pending', version.current)
      pending.current = structuredClone(data)
      pendingSelectionMappings.current = new Map(selectionMappings.current)
      await activeSave.current
      session.throwIfAborted()
      if (!autosave) await releaseEditing()
      return latestDocument.current
    }
    if (!unconfirmed.current && stable(data) === saved.current) {
      if (!conflictDetected.current) {
        pending.current = undefined
        setMessage(undefined)
        setState('saved')
      }
      if (!autosave) await releaseEditing()
      return latestDocument.current
    }
    pending.current = structuredClone(data)
    pendingSelectionMappings.current = new Map(selectionMappings.current)
    const currentProps = propsRef.current
    const startingVersion = version.current
    setState('saving')
    let workspaceChanged = false
    let submitted: EditorData | undefined
    let failedScope: { key: string; locale?: string | undefined } | undefined
    let createdTranslationLocale: string | undefined
    const operation = (async (): Promise<DashboardDocument> => {
      while (pending.current) {
        let snapshot: EditorData = pending.current === 'latest' ? structuredClone(form.getValues()) : pending.current
        const mappingsSnapshot = pendingSelectionMappings.current
        pending.current = undefined
        pendingSelectionMappings.current = undefined
        if (!unconfirmed.current && stable(snapshot) === saved.current) continue
        if (hasUnparsedField(form.formState.errors)) throw new DashboardMessageError('editor.document.fixFieldsBeforeSave')
        if (currentProps.workspace) {
          const workspace = currentProps.workspace
          const scopes = [
            { key: 'shared', locale: undefined, localized: false },
            ...workspace.locales.map((item, index) => ({ key: `translations.l${index}`, locale: item.locale, localized: true })),
          ]
          for (const scope of scopes) {
            const before = dataAt(acknowledged.current, scope.key)
            const next = dataAt(snapshot, scope.key)
            const patch = scopePatch(currentProps.model.fields, before, next, scope.localized)
            if (!Object.keys(patch).length) {
              writeAt(acknowledged.current, scope.key, structuredClone(next))
              saved.current = stable(acknowledged.current)
              continue
            }
            const creating = scope.locale !== undefined && !existingLocales.current.has(scope.locale)
            if (creating && !scopeHasContent(currentProps.model.fields, patch)) {
              // Untouched or cleared inputs in an absent locale have no row to update.
              writeAt(acknowledged.current, scope.key, structuredClone(next))
              saved.current = stable(acknowledged.current)
              continue
            }
            const data = persistedStructureData(currentProps.model.fields, patch)
            const expected = { expectedVersion: version.current }
            submitted = next
            failedScope = scope
            if (creating) await releaseEditing()
            const edit = creating ? undefined : await editProof(patch, scope.locale)
            session.throwIfAborted()
            trace?.record('sending', version.current)
            const response = creating && scope.locale ? await currentProps.client.createLocale(currentProps.model.id, workspace.id, {
              locale: scope.locale, data, explicitOnly: true, ...expected,
            }) : await currentProps.client.updateDocument(currentProps.model.id, workspace.id, {
              ...(scope.locale ? { locale: scope.locale } : {}), scope: scope.localized ? 'localized' : 'shared', data, ...expected,
              ...(edit && { edit: autosave ? edit : { ...edit, releaseOnSave: true } }),
              ...(autosave && currentProps.model.publishing ? { mode: 'autosave' as const } : {}),
              ...discussionMappingPatch(mappingsSnapshot, patch, revisionValue, scope.localized ? scope.locale : undefined),
            })
            session.throwIfAborted()
            if (edit && !autosave) editing.current.get(scope.locale ?? '')?.committed()
            if (!response.document?.version) throw new DashboardMessageError('editor.document.scopeReloadFailed')
            trace?.record('acknowledged', version.current)
            if (creating && scope.locale) createdTranslationLocale = scope.locale
            if (scope.locale) existingLocales.current.add(scope.locale)
            const document = response.document
            const assigned = new Map<string, string>()
            visitStructureRows(currentProps.model.fields, patch, (row, path) => {
              const stored = valueAt(document, path)
              if (isTemporaryRowId(row.id) && isRecord(stored) && typeof stored.id === 'string') assigned.set(row.id, stored.id)
            })
            if (assigned.size) {
              for (const [temporary, actual] of assigned) rowIdentities.current.set(temporary, actual)
              const adopt = (values: EditorData, updateForm = false) => visitStructureRows(currentProps.model.fields, values, (row, path) => {
                const id = typeof row.id === 'string' ? assigned.get(row.id) : undefined
                if (id && updateForm) form.setValue(`${scope.key}.${path}.id`, id)
                else if (id) row.id = id
              })
              adopt(next)
              if (typeof pending.current === 'object') adopt(dataAt(pending.current, scope.key))
              if (mounted.current) {
                applyingIdentity.current = true
                try { adopt(dataAt(form.getValues(), scope.key), true) } finally { applyingIdentity.current = false }
              }
            }
            version.current = document.version ?? version.current
            latestDocument.current = document
            writeAt(acknowledged.current, scope.key, structuredClone(next))
            saved.current = stable(acknowledged.current)
            failedScope = undefined
            workspaceChanged = true
          }
          continue
        }
        const { fields } = currentProps.model
        const shared = currentProps.locale ? scopePatch(fields, acknowledged.current, snapshot, false) : undefined
        const local = scopePatch(fields, acknowledged.current, snapshot, currentProps.locale ? true : undefined)
        const saveShared = shared && Object.keys(shared).length > 0
        const patch = saveShared ? shared : local
        if (!Object.keys(patch).length) {
          acknowledged.current = snapshot
          saved.current = stable(snapshot)
          continue
        }
        // Acknowledge only the saved scope. The next iteration uses its returned version.
        if (saveShared && Object.keys(local).length) {
          pending.current = snapshot
          pendingSelectionMappings.current = mappingsSnapshot
          snapshot = localizedDocumentValues(fields, snapshot, acknowledged.current)
        }
        submitted = snapshot
        const edit = await editProof(patch, saveShared ? undefined : currentProps.locale)
        session.throwIfAborted()
        trace?.record('sending', version.current)
        const response = await currentProps.client.updateDocument(currentProps.model.id, currentProps.document.id, {
          ...(saveShared ? { scope: 'shared' as const }
            : currentProps.locale ? { scope: 'localized' as const, locale: currentProps.locale } : {}),
          data: persistedStructureData(fields, patch), ...(edit && { edit: autosave ? edit : { ...edit, releaseOnSave: true } }),
          expectedVersion: version.current,
          ...(autosave && currentProps.model.publishing ? { mode: 'autosave' as const } : {}),
          ...discussionMappingPatch(mappingsSnapshot, patch, revisionValue, saveShared ? undefined : currentProps.locale),
        })
        session.throwIfAborted()
        if (edit && !autosave) editing.current.get(saveShared ? '' : currentProps.locale ?? '')?.committed()
        const committed = response.document
        if (!committed?.version || committed.id !== currentProps.document.id)
          throw new DashboardMessageError('editor.document.reloadAfterSaveFailed')
        trace?.record('acknowledged', version.current)
        const assigned = new Map<string, string>()
        visitStructureRows(currentProps.model.fields, snapshot, (item, path) => {
          if (!isTemporaryRowId(item.id)) return
          const serverRow = path.split('.').reduce<unknown>((value, segment) =>
            Array.isArray(value) ? value[Number(segment)] : isRecord(value) ? value[segment] : undefined, committed)
          if (isRecord(serverRow) && typeof serverRow.id === 'string') assigned.set(item.id, serverRow.id)
        })
        if (assigned.size) {
          for (const [temporary, actual] of assigned) rowIdentities.current.set(temporary, actual)
          const adopt = (data: EditorData) => visitStructureRows(currentProps.model.fields, data, item => {
            if (typeof item.id === 'string') item.id = assigned.get(item.id) ?? item.id
          })
          adopt(snapshot)
          if (typeof pending.current === 'object') adopt(pending.current)
          if (mounted.current) {
            applyingIdentity.current = true
            try {
              visitStructureRows(currentProps.model.fields, form.getValues(), (item, path) => {
                const id = typeof item.id === 'string' ? assigned.get(item.id) : undefined
                if (id) form.setValue(`${path}.id`, id)
              })
            } finally { applyingIdentity.current = false }
          }
        }
        version.current = committed.version
        acknowledged.current = snapshot
        saved.current = stable(snapshot)
        unconfirmed.current = false
        // Acknowledge the submitted scope before any fallible follow-up read.
        const locale = currentProps.locale
        const document = saveShared && locale
          ? await refreshCommittedLocale(committed, locale, () =>
              currentProps.client.getDocument(currentProps.model.id, currentProps.document.id, locale))
          : committed
        session.throwIfAborted()
        latestDocument.current = document
        if (mounted.current) currentProps.onDocument(document)
      }
      unconfirmed.current = false
      if (mounted.current) {
        if (hasUnparsedField(form.formState.errors)) {
          pending.current = undefined
          const error = new DashboardMessageError('editor.document.fixFieldsBeforeSave')
          setMessage({ kind: 'error', error })
          setState('failed')
        } else {
          setMessage(undefined)
          setState(stable(form.getValues()) === saved.current ? 'saved' : 'dirty')
        }
      }
      return latestDocument.current
    })()
    activeSave.current = operation
    try {
      const result = await operation
      session.throwIfAborted()
      if (mounted.current && saveErrorPaths.current.size) {
        const cleared = [...saveErrorPaths.current].filter(path => form.getFieldState(path).error?.type === 'server')
        form.clearErrors(cleared)
        saveErrorPaths.current.clear()
        setFieldFailures(previous => {
          const next = new Map(previous)
          for (const path of cleared) next.delete(path)
          return next
        })
      }
      if (!autosave) await releaseEditing()
      session.throwIfAborted()
      if (activeSave.current === operation) activeSave.current = null
      if (createdTranslationLocale && currentProps.onOpenCreatedTranslation) {
        const openLocale = currentProps.onOpenCreatedTranslation
        const targetLocale = createdTranslationLocale
        dashboardToast.success(uiMessage('common.status.saved'), {
          contextAction: {
            label: uiMessage('common.actions.openTranslation'),
            run: () => openLocale(targetLocale),
          },
        })
      }
      if (hasUnparsedField(form.formState.errors)) pending.current = undefined
      if (pending.current) return save(form.getValues() as EditorData, autosave)
      return result
    } catch (error) {
      session.throwIfAborted()
      retryAutosave.current = autosave
      const uncertain = error instanceof DashboardRequestError && (error.outcome === 'unknown' || error.outcome === 'committed')
      const conflict = uncertain || error instanceof DashboardRequestError && error.code === 'CONCURRENCY_CONFLICT'
      trace?.record(uncertain ? error.outcome === 'committed' ? 'refreshFailed' : 'unknown'
        : conflict ? 'conflict' : 'failed', version.current)
      setState(conflict ? 'conflict' : 'failed')
      unconfirmed.current = true
      conflictDetected.current = conflict
      setMessage({ kind: 'error', error, ...(failedScope ? { scope: failedScope.locale ?? null } : {}) })
      if (!conflict && error instanceof DashboardRequestError) {
        const issues = error.validationIssues.length ? error.validationIssues : error.validation ? [{
          path: error.validation.path, code: error.code, message: error.validation.literalMessage ?? error.message,
        }] : []
        for (const issue of issues) {
          const field = validationIssueFieldPath(issue.path, currentProps.model.id)
          if (!field) continue
          const current = failedScope ? dataAt(form.getValues(), failedScope.key) : form.getValues()
          const target = submitted ? occurrencePath(field, submitted, current) : field
          if (!target) continue
          const path = failedScope ? `${failedScope.key}.${target}` : target
          setFieldFailures(previous => new Map(previous).set(path, validationIssueError(error, issue)))
          saveErrorPaths.current.add(path)
          form.setError(path, { type: 'server' })
        }
      }
      if (!hasUnparsedField(form.formState.errors)) pending.current ??= data
      throw error
    } finally {
      if (activeSave.current === operation) activeSave.current = null
      if (!session.aborted) recoveryRefresh.current()
      if (workspaceChanged && mounted.current) currentProps.onLocalizationSaved?.()
      if (currentProps.commentsEnabled && version.current !== startingVersion) {
        void queryClient.invalidateQueries({ queryKey: commentQueryKey({
          model: currentProps.model.id, documentId: currentProps.document.id, stage: 'draft',
        }) })
      }
    }
  }, [form, editProof, releaseEditing, trace, queryClient, commentQueryKey])

  useEffect(() => {
    if (editingDisabled) return
    const unsubscribe = form.subscribe({ formState: { values: true }, callback: ({ values, name }) => {
      const current = values as EditorData
      if (!mounted.current || conflictDetected.current || applyingIdentity.current) return
      // A changed text field proves the form is dirty. Reverts and unnamed
      // updates still compare the entire form, including sibling edits.
      const edited = name && valueAt(current, name)
      const changedText = name && typeof edited === 'string' && edited !== valueAt(acknowledged.current, name)
      if (!activeSave.current && !unconfirmed.current && !changedText && stable(current) === saved.current) {
        if (timer.current) window.clearTimeout(timer.current)
        timer.current = undefined
        pending.current = undefined
        pendingSelectionMappings.current = undefined
        void releaseEditing()
        setState('saved')
        setMessage(undefined)
        return
      }
      if (!activeSave.current && !props.model.upload) {
        const demand = (before: EditorData, after: EditorData, localized?: boolean, locale?: string) => {
          const patch = scopePatch(props.model.fields, before, after, localized)
          void editProof(patch, locale)?.catch(leaseFailure)
        }
        if (props.workspace) {
          demand(dataAt(acknowledged.current, 'shared'), dataAt(current, 'shared'), false)
          props.workspace.locales.forEach((item, index) => {
            if (!existingLocales.current.has(item.locale)) return
            const key = `translations.l${index}`
            demand(dataAt(acknowledged.current, key), dataAt(current, key), true, item.locale)
          })
        } else if (props.locale) {
          demand(acknowledged.current, current, false)
          demand(acknowledged.current, current, true, props.locale)
        } else demand(acknowledged.current, current)
      }
      setState(previous => previous === 'saving' || previous === 'failed' || previous === 'conflict' ? previous : 'dirty')
      if (!props.model.publishing || autosaveInterval === undefined) return
      if (activeSave.current) {
        scheduleAutosave(timer, undefined, () => {})
        trace?.record('pending', version.current)
        pending.current = 'latest'
        pendingSelectionMappings.current = new Map(selectionMappings.current)
        return
      }
      const drafts = props.model.lifecycle?.drafts
      const maxWait = drafts && drafts.autosave ? drafts.autosave.maxWait : undefined
      scheduleAutosave(timer, autosaveInterval, reason => {
        trace?.record(reason, version.current)
        void save(form.getValues() as EditorData, true).catch(() => undefined)
      }, window, maxWait)
    } })
    return () => {
      unsubscribe()
      if (timer.current !== undefined) window.clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [autosaveInterval, editingDisabled, form, props.model, props.workspace, props.locale, save, editProof, leaseFailure, releaseEditing, trace])

  useEffect(() => {
    if (!invalidJsonPending) return
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = undefined
    pending.current = undefined
    pendingSelectionMappings.current = undefined
    const error = new DashboardMessageError('editor.document.fixFieldsBeforeSave')
    setMessage({ kind: 'error', error })
    setState('failed')
  }, [invalidJsonPending])

  useEffect(() => {
    setRecoveryRecord(undefined)
    setRecoveryOwner(undefined)
    setRecoveryRecords([])
    setRecoveryWarning(false)
    if (!props.recoveryIdentity || props.readOnly || !recoveryModel.publishing) return
    let disposed = false
    let timer: number | undefined
    let key: string | undefined
    let running = Promise.resolve()
    let hasWritten = false
    const id = crypto.randomUUID()
    const publishWarning = (warning: boolean) => { if (!disposed) setRecoveryWarning(warning) }
    const identity = props.recoveryIdentity
    const scopes = revisionScopes(props.workspace)
    const schedule = () => {
      if (!key) return
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(persist, 350)
    }
    const persist = () => {
      if (!key) return
      const scope = key
      const data = form.getValues()
      const changes = revisionChanges(recoveryModel, acknowledged.current, data, scopes ?? [{ key: '' }], true)
      if (!changes.length && !hasWritten) return
      let snapshot: RevisionChange[]
      try {
        snapshot = changes.map(change => ({ ...change, before: structuredClone(change.before), after: structuredClone(change.after) }))
      } catch {
        publishWarning(true)
        return
      }
      const base = version.current
      hasWritten = snapshot.length > 0
      running = running.then(() => storeRecovery(id, scope, base, snapshot))
        .then(success => publishWarning(!success), () => { hasWritten = true; publishWarning(true) })
    }
    void recoveryScope(identity, props.client.recoveryEndpoint, recoveryModel, props.document.id, props.allLocales ? 'all' : props.locale ?? '')
      .then(async scope => {
        if (disposed) return
        key = scope
        schedule()
        const legacyScope = recoveryModel === props.model ? scope : await recoveryScope(identity, props.client.recoveryEndpoint, props.model, props.document.id, props.allLocales ? 'all' : props.locale ?? '')
        const records = [...await listRecovery(scope), ...(legacyScope === scope ? [] : await listRecovery(legacyScope))]
          .sort((left, right) => right.updated - left.updated)
        if (!disposed) {
          setRecoveryRecords(records.filter(record => record.id !== id))
          setRecoveryOwner(identity)
        }
      }).catch(() => publishWarning(true))
    recoveryRefresh.current = schedule
    const unsubscribe = form.subscribe({ formState: { values: true }, callback: schedule })
    const hide = () => { if (document.visibilityState === 'hidden') persist() }
    document.addEventListener('visibilitychange', hide)
    return () => {
      disposed = true
      recoveryRefresh.current = () => undefined
      if (timer !== undefined) window.clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', hide)
      persist()
    }
  }, [form, props.client, props.document.id, recoveryModel, props.readOnly, props.recoveryIdentity, props.allLocales, props.locale, isMultilingual])

  const flush = useCallback(async (autosave = false): Promise<DashboardDocument> => {
    if (propsRef.current.readOnly || propsRef.current.model.lifecycle?.actions?.update === false) return latestDocument.current
    if (propsRef.current.canEdit === false) throw new DashboardMessageError('errors.methodUnavailable')
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = undefined
    if (hasUnparsedField(form.formState.errors)) {
      const error = new DashboardMessageError('editor.document.fixFieldsBeforeSave')
      setState('failed')
      setMessage({ kind: 'error', error })
      throw error
    }
    return save(form.getValues() as EditorData, autosave)
  }, [form, save])

  useEffect(() => { props.onFlushReady?.(flush); return () => props.onFlushReady?.(async () => latestDocument.current) }, [props.onFlushReady, flush])
  const adoptVersion = useCallback((nextVersion: number, document?: DashboardDocument): void => {
    if (nextVersion < version.current) return
    version.current = nextVersion
    latestDocument.current = document ?? { ...latestDocument.current, version: nextVersion }
  }, [])
  useEffect(() => { props.onVersionReady?.(adoptVersion); return () => props.onVersionReady?.(() => undefined) }, [props.onVersionReady, adoptVersion])

  const resolveConflict = async (keep: ReadonlySet<string>, changes: readonly RevisionChange[], remote: EditorData, expectedVersion: number, locales: ReadonlySet<string>, remoteDocument?: DashboardDocument | null) => {
    if (lifecycleInFlight.current || activeSave.current) throw new DashboardMessageError('editor.document.operationInProgress')
    lifecycleInFlight.current = true
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = undefined
    pending.current = undefined
    pendingSelectionMappings.current = undefined
    conflictDetected.current = false
    unconfirmed.current = false
    applyingIdentity.current = true
    try {
      acknowledged.current = structuredClone(remote)
      saved.current = stable(remote)
      await releaseEditing()
      version.current = expectedVersion
      latestDocument.current = { ...(remoteDocument ?? latestDocument.current), version: expectedVersion }
      existingLocales.current = new Set(locales)
      historyEpoch.current++
      rowIdentities.current.clear()
      form.reset(structuredClone(remote))
      for (const change of changes) if (keep.has(change.key)) form.setValue(change.name, structuredClone(change.after ?? null), { shouldDirty: true })
      await flush()
      if (remoteDocument && !keep.size) props.onDocument(remoteDocument)
      setConflictOpen(false)
      props.onLocalizationSaved?.()
    } catch (error) {
      if (conflictDetected.current) setConflictRound(round => round + 1)
      throw error
    } finally { applyingIdentity.current = false; lifecycleInFlight.current = false }
  }
  const openConflict = () => { setConflictRound(round => round + 1); setConflictOpen(true) }
  const canRevertReviewedField = (change: RevisionChange) => {
    const current = propsRef.current
    if (current.readOnly || current.canEdit === false || lifecycleInFlight.current || conflictDetected.current ||
      historyExcluded(change.field) || (change.before === undefined && (change.field.required || change.after === undefined))) return false
    return change.scope.locale
      ? existingLocales.current.has(change.scope.locale) &&
        Boolean(published.data?.workspace?.locales.some(variant => variant.locale === change.scope.locale && variant.values !== null))
      : Boolean(current.workspace ? published.data?.workspace?.shared : published.data?.document)
  }
  const revertReviewedField = async (change: RevisionChange) => {
    if (!canRevertReviewedField(change) || !equalContent(form.getValues(change.name), change.after)) return
    const complex = (change.before !== null && typeof change.before === 'object') || (change.after !== null && typeof change.after === 'object')
    if (complex && !await prompt(t => ({ title: t('editor.document.revertFieldTitle'), description: t('editor.document.revertFieldDescription'), confirmText: t('editor.document.revertFieldAction'), confirmIcon: icons.action.restore, cancelText: t('editor.document.keepCurrent') }))) return
    if (!canRevertReviewedField(change) || !equalContent(form.getValues(change.name), change.after)) return
    form.setValue(change.name, structuredClone(change.before ?? null), { shouldDirty: true })
  }

  const restoreExclusively = useCallback(async <T,>(run: (saved: DashboardDocument) => Promise<T>): Promise<T> => {
    if (lifecycleInFlight.current || propsRef.current.readOnly || propsRef.current.canEdit === false) throw new DashboardMessageError('editor.document.operationInProgress')
    lifecycleInFlight.current = true
    setPublishing(true)
    try {
      const current = await flush()
      if (activeSave.current || pending.current || unconfirmed.current || stable(form.getValues()) !== saved.current) {
        throw new DashboardMessageError('editor.document.restoreDraftChanged')
      }
      return await run(current)
    }
    catch (error) {
      if (error instanceof DashboardRequestError && error.code === 'CONCURRENCY_CONFLICT') {
        conflictDetected.current = true
        unconfirmed.current = true
        setState('conflict')
        setMessage({ kind: 'error', error })
      }
      throw error
    } finally { lifecycleInFlight.current = false; setPublishing(false) }
  }, [flush])
  const restoreFieldValue = useCallback(async (path: readonly string[], locale: string | undefined, value: unknown) => {
    const current = propsRef.current
    const scope = revisionScopes(current.workspace).find(item => (item.locale ?? undefined) === locale)
    if (!scope || locale && !existingLocales.current.has(locale)) throw new DashboardMessageError('editor.document.translationUnavailable')
    await restoreExclusively(async () => {
      const field = formElement.current && editorialField(formElement.current, JSON.stringify([locale ?? null, ...path]))
      const name = field?.dataset.editorialFormPath
      if (!name) throw new DashboardMessageError('editor.document.fieldUnavailable')
      form.setValue(name, structuredClone(value ?? null), { shouldDirty: true })
      await flush()
      historyEpoch.current++
    })
  }, [flush, form, restoreExclusively])
  useEffect(() => { props.onRestoreReady?.(restoreExclusively) }, [props.onRestoreReady, restoreExclusively])
  useEffect(() => { props.onRestoreFieldReady?.(restoreFieldValue) }, [props.onRestoreFieldReady, restoreFieldValue])
  const leaveEditor = async () => {
    if (lifecycleInFlight.current) return false
    if (!hasPendingEdits()) return true
    if (autosaveInterval !== undefined || activeSave.current) {
      try { await flush(); return true } catch { /* Offer an explicit choice after a failed save. */ }
    }
    if (!await prompt(t => ({ title: t('editor.document.leaveUnsavedTitle'), description: t('editor.document.leaveUnsavedDescription'), confirmText: t('editor.document.discardAndLeave'), confirmIcon: icons.action.discard, cancelText: t('editor.document.keepEditing'), variant: 'danger' }))) return false
    if (activeSave.current || lifecycleInFlight.current) return false
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = undefined
    pending.current = undefined
    conflictDetected.current = false
    unconfirmed.current = false
    applyingIdentity.current = true
    try { form.reset(structuredClone(acknowledged.current)) } finally { applyingIdentity.current = false }
    recoveryRefresh.current()
    return true
  }
  const hasPendingEdits = () => !props.readOnly && (
    stable(form.getValues()) !== saved.current || lifecycleInFlight.current || Boolean(activeSave.current) ||
    Boolean(pending.current) || unconfirmed.current || hasUnparsedField(form.formState.errors)
  )
  useBlocker({
    shouldBlockFn: async ({ current, next }) => !queryPlaygroundOnly(current, next) && !(await leaveEditor()),
    enableBeforeUnload: hasPendingEdits,
  })

  useEffect(() => { props.onCloseGuard?.(leaveEditor) })

  const handlePublicationError = (error: unknown) => {
    if (!(error instanceof Error)) return
    if (error instanceof DashboardRequestError && (error.code === 'CONCURRENCY_CONFLICT' || (error.outcome === 'unknown' || error.outcome === 'committed'))) {
      conflictDetected.current = true
      unconfirmed.current = true
      setState('conflict')
    }
    setMessage({ kind: 'error', error })
    const details = error instanceof DashboardRequestError ? error.issues : []
    setIssues(details)
    let firstPath: string | undefined
    const mappedPaths = new Set<string>()
    for (const issue of details) {
      const key = integrityFieldKey(issue)
      const path = key && formElement.current ? editorialField(formElement.current, key)?.dataset.editorialFormPath : undefined
      if (!path) continue
      mappedPaths.add(path)
      setFieldFailures(previous => new Map(previous).set(path, issue))
      form.setError(path, { type: 'server' })
      publicationErrorPaths.current.push(path)
      firstPath ??= path
    }
    if (error instanceof DashboardRequestError) for (const issue of error.validationIssues) {
      const path = validationIssueFieldPath(issue.path, props.model.id)
      if (!path || mappedPaths.has(path)) continue
      mappedPaths.add(path)
      const failure = validationIssueError(error, issue)
      setFieldFailures(previous => new Map(previous).set(path, failure))
      form.setError(path, { type: 'server' })
      publicationErrorPaths.current.push(path)
      firstPath ??= path
    }
    const path = firstPath ?? (!details.length ? validationPath(error, props.model.id) : undefined)
    if (path) {
      setFilters(defaultWorkspaceFilters)
      setReveal({ path })
      if (!firstPath) {
        if (error instanceof DashboardRequestError) setFieldFailures(previous => new Map(previous).set(path, error))
        form.setError(path, { type: 'server' })
        publicationErrorPaths.current.push(path)
      }
    }
  }

  const submit = async (action: 'publish' | 'unpublish', scope?: string): Promise<boolean> => {
    if (lifecycleInFlight.current || props.readOnly || !dashboardActions(props.model)[action] || action === 'publish' && props.canPublish === false) return false
    lifecycleInFlight.current = true
    setPublishing(true)
    setIssues([])
    form.clearErrors(publicationErrorPaths.current)
    publicationErrorPaths.current = []
    let publishVersion: number | undefined
    let completed = false
    const reviewedAtStart = reviewOpen ? reviewedValues.current : undefined
    try {
      if (action === 'publish' && reviewOpen) {
        if (props.workspace && !props.allLocales && scope !== props.locale) throw new DashboardMessageError('editor.document.reviewPublicationLocale')
        const currentPublished = await published.refetch()
        if (currentPublished.error) throw currentPublished.error
        const current = props.workspace ? workspaceValues(props.workspace, currentPublished.data?.workspace) : currentPublished.data?.document ?? {}
        if (!reviewedAtStart || !equalContent(current, publishedValues) || !equalContent(reviewedAtStart, form.getValues())) {
          throw new DashboardMessageError('editor.document.reviewChanged')
        }
      }
      await flush()
      if (action === 'publish' && reviewOpen && !equalContent(reviewedAtStart, form.getValues())) {
        throw new DashboardMessageError('editor.document.reviewChangedWhileSaving')
      }
      const expectedVersion = version.current
      const getVersion = () => {
        if (version.current !== expectedVersion || activeSave.current || pending.current || unconfirmed.current ||
            stable(form.getValues()) !== saved.current || hasUnparsedField(form.formState.errors)) {
          throw new DashboardMessageError('editor.document.draftChangedDuringOperation')
        }
        return expectedVersion
      }
      getVersion()
      if (action === 'unpublish' && scope) {
        const nextVersion = await props.onUnpublishLocale?.(scope, getVersion)
        if (nextVersion !== undefined) adoptVersion(nextVersion)
        completed = nextVersion !== undefined
      } else if (action === 'publish') {
        publishVersion = expectedVersion
        if (await props.onPublish?.(getVersion, scope)) {
          setBlockedPublication(undefined)
          completed = true
        }
      }
    } catch (error) {
      if (action === 'publish' && error instanceof DashboardRequestError) {
        if (error.status === 403) setPublicationDenied(true)
        if (error.code === 'PUBLICATION_VALIDATION_ERROR' && publishVersion !== undefined && error.issues.length &&
          error.issues.every(issue => issue.code === 'REQUIRED_FIELD' || issue.code === 'INVALID_FIELD')) {
          const rejectedVersion = publishVersion
          setBlockedPublication(previous => ({
            scopes: new Set([...(previous?.version === rejectedVersion ? previous.scopes : []), scope]),
            version: rejectedVersion,
          }))
        }
      }
      handlePublicationError(error)
    }
    finally { lifecycleInFlight.current = false; setPublishing(false) }
    return completed
  }

  const saveStatus = state === 'saved' && unparsed ? 'dirty' : state
  const statusText = saveStatus === 'conflict' && saveMessage?.kind === 'error' && saveMessage.error instanceof DashboardRequestError && (saveMessage.error.outcome === 'unknown' || saveMessage.error.outcome === 'committed')
    ? dashboardErrorMessage(t, saveMessage.error) : saveStatus === 'saved' ? t('common.status.saved') : saveStatus === 'dirty' ? t('common.status.unsaved') :
    saveStatus === 'saving' ? t('common.status.saving') : saveStatus === 'conflict' ? t('editor.document.versionConflict') : t('common.status.saveFailed')
  const validationSummary = state === 'failed' && formElement.current
    ? collectFormErrorPaths(form.formState.errors).flatMap(path => {
      const field = [...formElement.current!.querySelectorAll<HTMLElement>('[data-editorial-form-path]')]
        .find(candidate => candidate.dataset.editorialFormPath === path)
      const key = field?.dataset.editorialField
      const error = form.getFieldState(path as Path<FieldValues>).error
      if (!field || !key || !error) return []
      const failure = fieldFailures.get(path)
      const description = failure instanceof DashboardRequestError ? dashboardErrorMessage(t, failure)
        : failure ? fieldIssueMessage(t, failure)
          : error.type === 'parse' ? t('validation.invalidJson')
            : error.type === 'required' ? t('validation.required') : t('validation.invalid')
      return [{ key, label: field.dataset.editorialLabel ?? path, description }]
    })
    : []
  const title = <EditorTitle model={props.model} workspace={props.workspace} locale={props.locale} />
  const publicationStatus = props.model.publishing
    ? <ToolbarPublicationStatus status={props.coverage?.status ?? props.document.status ?? 'draft'}
        locales={props.allLocales ? props.workspace?.locales : undefined} readOnly={props.readOnly} />
    : undefined
  const publishScope = props.workspace ? props.allLocales ? allLocaleOption : props.locale : undefined
  const pendingEdits = state === 'dirty' || state === 'saving'
  const mayPublish = props.canPublish !== false && !publicationDenied
  const publicationBlockReason = (scope: string | undefined) => {
    if (!mayPublish) return t('editor.document.publicationUnavailable')
    if (reviewOpen && props.workspace && !props.allLocales && scope !== props.locale) return t('editor.document.reviewPublicationLocale')
    if (state === 'conflict') return t('editor.document.conflictBeforePublish')
    if (state === 'failed') return t('editor.document.saveBeforePublish')
    const scopeBlocked = !pendingEdits && blockedPublication?.scopes.has(scope) && blockedPublication.version === version.current
    if (unparsed || scopeBlocked) return t('editor.document.validationBeforePublish')
    const hasPublication = props.workspace
      ? props.workspace.locales.some((variant, index) => {
        if (scope !== allLocaleOption && variant.locale !== scope) return false
        if (variant.values !== null || existingLocales.current.has(variant.locale)) return variant.status !== 'published' || pendingEdits
        return pendingEdits && scopeHasContent(props.model.fields, dataAt(form.getValues(), `translations.l${index}`))
      })
      : props.document.status !== 'published' || pendingEdits
    return hasPublication ? undefined : t('publishing.nothingToPublish')
  }
  const editorActions = useRef<Partial<EditorActions>>({})
  const registerActions = useCallback((actions: Partial<EditorActions>) => {
    Object.assign(editorActions.current, actions)
  }, [])
  const editorForm = useMemo<EditorForm>(() => ({
    store: form,
    validate: schema => validateStandardSchema(schema, form.getValues()),
  }), [form])
  const actions = dashboardActions(props.model)
  const collection = !props.onCloseGuard && !props.model.singleton && !props.model.upload
  const writable = !editingDisabled && !publishing && state !== 'conflict'
  const snapshot = {
    id: props.document.id, model: props.model, locale: props.locale, status: saveStatus,
    version: version.current, document: latestDocument.current, form: editorForm,
    isDirty: formDirty || pendingEdits || unparsed || state === 'failed' || state === 'conflict',
    isValid: formValid && !unparsed, isSaving: state === 'saving', isPublishing: publishing,
    canSave: writable && actions.update,
    canPublish: writable && props.model.publishing && actions.publish && !publicationBlockReason(publishScope),
    canUnpublish: writable && !props.allLocales && actions.unpublish && props.document.recordCapabilities?.unpublish !== false,
    canDiscardDraft: writable && !props.allLocales && props.model.publishing && actions.discardDraft && props.document.recordCapabilities?.unpublish !== false,
    canDelete: writable && collection && actions.delete && props.document.recordCapabilities?.delete !== false,
    canDuplicate: writable && collection && actions.duplicate && actions.create && !!props.onDuplicateDraft,
    canRestore: writable && actions.restore && !!props.model.lifecycle?.revisions &&
      props.model.access?.revisions !== false && props.model.access?.revisionRestore !== false,
  }
  const [editorStore] = useState(() => {
    function action<K extends keyof EditorActions>(key: K): EditorActions[K] {
      const method = editorActions.current[key]
      if (!method) throw new DashboardMessageError('editor.document.editorUnavailable')
      return method
    }
    return new EditorStore({
      ...snapshot,
      save: async () => action('save')(),
      publish: async () => action('publish')(),
      unpublish: async () => action('unpublish')(),
      discardDraft: async () => action('discardDraft')(),
      delete: async () => action('delete')(),
      duplicate: async () => action('duplicate')(),
      restore: async revisionId => action('restore')(revisionId),
    })
  })
  useEffect(() => { editorStore.update(snapshot) })
  useEffect(() => {
    registerActions({
      save: async () => {
        if (!editorStore.getSnapshot().canSave) throw new DashboardMessageError('errors.methodUnavailable')
        return flush()
      },
      publish: async () => {
        if (!editorStore.getSnapshot().canPublish) throw new DashboardMessageError('errors.methodUnavailable')
        return submit('publish', publishScope)
      },
      restore: async revisionId => {
        if (!editorStore.getSnapshot().canRestore) {
          throw new DashboardMessageError('errors.methodUnavailable')
        }
        await restoreExclusively(async saved => {
          if (saved.version === undefined) throw new DashboardMessageError('editor.document.draftVersionUnavailable')
          const revision = await props.client.getRevision(props.model.id, props.document.id, revisionId)
          const restoreLocale = revision.locale ?? props.locale
          const result = await props.client.restoreRevision(props.model.id, props.document.id, revisionId, {
            ...(restoreLocale ? { locale: restoreLocale } : {}), expectedVersion: saved.version,
          })
          await props.onRevisionRestored?.(result.document ?? undefined)
        })
      },
    })
    return () => registerActions({
      save: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
      publish: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
      restore: async () => { throw new DashboardMessageError('editor.document.editorUnavailable') },
    })
  })
  const saveAction = !editingDisabled && (!props.model.publishing || autosaveInterval === undefined)
    ? <Button type="button" size="sm" variant={props.model.publishing ? 'secondary' : undefined} disabled={props.model.publishing && publishing} loading={state === 'saving'} onClick={() => void flush().catch(() => undefined)}><Icon icon={icons.action.save} />{t('common.actions.save')}</Button>
    : undefined
  const editorialActions = props.model.publishing && !reviewOpen && <EditorialActions
    key={JSON.stringify([props.model.id, props.document.id, props.locale, props.document.version])}
    client={props.client} scope={{ model: props.model.id, documentId: props.document.id, locale: props.locale ?? null }}
    revision={props.document.version ?? 1} disabled={unparsed || publishing || state !== 'saved'}
    locales={props.workspace?.locales.filter(row => row.values !== null).map(row => row.locale) ?? (props.locale ? [props.locale] : [])} />
  const publishAction = props.model.publishing && !props.readOnly && mayPublish
    ? <PublicationAction scope={publishScope} locales={props.workspace && (!reviewOpen || props.allLocales) ? props.workspace.locales.map(variant => variant.locale) : undefined}
        localeMetadata={props.localeMetadata} publishing={publishing} mayPublish={mayPublish} blockReason={publicationBlockReason}
        onPublish={scope => void submit('publish', scope)} />
    : undefined
  const primaryAction = props.model.publishing ? publishAction : saveAction

  const zoneContext = { model: props.model.id, documentId: props.document.id, locale: props.locale, stage: commentStage, revision: props.document.version ?? 1, canWrite: !editingDisabled, view: props.singleton ? 'singleton' : 'document' }
  const documentForm = (
      <form ref={formElement} className={navigationOpen ? 'w-full max-w-[920px] pb-16' : 'mx-auto w-full max-w-[920px] pb-16'} data-read-only={editingDisabled || undefined} onSubmit={event => event.preventDefault()}>
        <ViewRegion name="content">
        <InjectionZone name="document.main.before" context={zoneContext} />
        <ExtensionPoint name="editor.fields" context={zoneContext}>
        <fieldset disabled={publishing} className="min-w-0">
          {props.workspace ? <LocalizationFields workspace={props.workspace} filters={filters} referenceLocale={props.locale} singleLocale={props.allLocales ? undefined : props.locale} onFieldHistory={props.onFieldHistory} model={props.model} client={props.client} metadata={props.localeMetadata} readOnly={editingDisabled} disabled={editingDisabled || publishing} renderValue={props.renderLocalizationValue} flush={flush} onReview={props.onLocalizationSaved} comments={fieldComments} activeTab={activeTab} onTabChange={setActiveTab} /> : <SchemaFieldTabs model={props.model} active={activeTab} onChange={setActiveTab} errors={form.formState.errors} renderField={field => <FieldRenderer key={field.path} field={field} disabled={editingDisabled || publishing} modelId={props.model.id} client={props.client} locale={props.locale} localeMetadata={props.localeMetadata} onFieldHistory={props.onFieldHistory} comments={fieldComments} />} />}
        </fieldset>
        </ExtensionPoint>
        <InjectionZone name="document.main.after" context={zoneContext} /></ViewRegion>
        <InjectionZone name="editor.panel" context={zoneContext} />
      </form>
  )
  const renderForm = (release: string | undefined, refresh: () => void) => {
    if (release === undefined) return <DraftPreview state={state} acknowledged={acknowledged}>{documentForm}</DraftPreview>
    const scopes = props.workspace ? ['shared', 'locale'] as const : ['document'] as const
    return scopes.map(scope => {
      const fields = props.model.fields.filter(field => scope === 'document' || Boolean(field.localized) === (scope === 'locale'))
      if (!fields.length) return null
      return <PresentationRelease key={JSON.stringify([release, scope, props.document.id, props.locale])}
        endpoint={props.client.recoveryEndpoint} release={release} model={props.model.id} documentId={props.document.id}
        scope={scope} locale={scope === 'locale' ? props.locale ?? '' : ''} refresh={refresh}>
        {fields.map(field => <FieldRenderer key={field.path} field={field} disabled={editingDisabled || publishing}
          modelId={props.model.id} client={props.client} locale={props.locale} localeMetadata={props.localeMetadata} />)}
      </PresentationRelease>
    })
  }
  const focusField = (path: string) => {
    const field = props.model.fields.find(item => item.path === path || item.name === path)
    if (field) openField(JSON.stringify([field.localized ? props.locale ?? null : null, ...field.path.split('.')]))
  }
  const inspectorVersion = useRef(version.current)
  useEffect(() => {
    if (!inspector || version.current === inspectorVersion.current) return
    inspectorVersion.current = version.current
    inspector.refresh()
  }, [inspector, version.current])
  useEffect(() => {
    if (inspector?.field) focusField(inspector.field)
  }, [inspector?.field])
  const renderToolbar = (trigger?: ReactNode, release = false) => (
    <DocumentToolbar status={publicationStatus} fullWidthDivider={!inspector && !presentationOpen && !props.onCloseGuard} className={inspector || presentationOpen ? 'flex-1 border-0 bg-transparent py-0' : ''}
      saveState={!editingDisabled && <>
        <ExtensionPoint name="editor.status" context={zoneContext}>
          <Text as="span" size="xsmall" role="status" data-state={saveStatus}
            className="min-h-10 @xl:min-h-0 text-ui-fg-subtle data-[state=conflict]:text-ui-fg-error data-[state=failed]:text-ui-fg-error data-[state=saving]:text-ui-fg-interactive">{statusText}</Text>
        </ExtensionPoint>
        {state === 'failed' && <Button type="button" size="sm" variant="ghost" disabled={unparsed || publishing}
          onClick={() => {
            trace?.record('retry', version.current)
            void flush(retryAutosave.current).catch(() => undefined)
          }}><Icon icon={icons.action.refresh} />{t('common.actions.retry')}</Button>}
        {state === 'conflict' && <Button type="button" size="sm" variant="ghost" onClick={openConflict}><Icon icon={icons.action.configure} />{t('editor.document.resolveConflict')}</Button>}
      </>}
      tools={<>
        <InjectionZone name="document.actions" context={zoneContext} />
        <ExtensionPoint name="editor.localization">{props.workspace && <TranslationsModal onReview={props.onLocalizationSaved} workspace={props.workspace} metadata={props.localeMetadata} preferenceScope={preferenceScope}
          model={props.model} client={props.client} readOnly={editingDisabled} preview={props.renderLocalizationValue}
          prepare={async () => {
            if (!editingDisabled) await flush()
            return { values: structuredClone(form.getValues()), version: version.current }
          }}
          persist={async (locale, values, expected, order) => {
            const index = props.workspace!.locales.findIndex(item => item.locale === locale)
            if (version.current !== expected || index < 0 || !equalContent(order, props.workspace!.locales.map(item => item.locale)) ||
              activeSave.current || lifecycleInFlight.current || conflictDetected.current || stable(form.getValues()) !== saved.current) {
              throw new DashboardMessageError('editor.document.draftChangedDuringOperation')
            }
            const snapshot = structuredClone(acknowledged.current)
            const path = `translations.l${index}`
            writeAt(snapshot, path, values)
            try {
              await save(snapshot)
            } catch (error) {
              // The grid owns unconfirmed edits. Never enqueue them for background autosave.
              pending.current = undefined
              pendingSelectionMappings.current = undefined
              throw error
            }
            applyingIdentity.current = true
            try { form.setValue(path, structuredClone(dataAt(acknowledged.current, path))) }
            finally { applyingIdentity.current = false }
            setState('saved')
            return { values: structuredClone(dataAt(acknowledged.current, path)), version: version.current }
          }} />}</ExtensionPoint>
        {props.commentsEnabled && <Tooltip content={t('editor.document.comments')}>
          <IconButton type="button" size="small" variant="ghost"
            aria-label={t('editor.document.comments')} aria-haspopup="dialog"
            aria-description={openThreadCount ? t('comments.threads.openThreadCount', { count: openThreadCount }) : undefined}
            onClick={event => openComments(documentCommentTarget, event.currentTarget)}>
            <span className="relative inline-flex" aria-hidden="true">
              <Icon icon={icons.content.comments} />
              {openThreadCount > 0 && <span className="absolute -end-px -top-px size-1.5 rounded-full bg-ui-bg-interactive ring-1 ring-ui-bg-subtle" />}
            </span>
          </IconButton>
        </Tooltip>}
        <Tooltip content={t('editor.document.outline.title')}>
          <IconButton ref={navigationTrigger} type="button" size="small" variant="ghost" aria-label={t('editor.document.outline.title')} aria-description={editorialFilter === 'all' ? undefined : t('editor.document.outline.filterActive')} aria-haspopup="dialog"
            aria-expanded={navigationOpen} onClick={() => preferences.setOutlineOpen(!navigationOpen)}><Icon icon={icons.editor.outline} /></IconButton>
        </Tooltip>
        {props.model.publishing && autosaveInterval === undefined && saveAction &&
          <ExtensionPoint name="editor.save" context={zoneContext}>{saveAction}</ExtensionPoint>}
        {!primaryAction && editorialActions}
        <ExtensionPoint name="editor.revisions">{props.renderHistory?.(publishing)}</ExtensionPoint>
        {trigger}
      </>}
      primaryAction={release || reviewOpen || !primaryAction ? undefined : props.model.publishing
        ? <ExtensionPoint name="editor.publish" context={zoneContext}>{editorialActions}{primaryAction}</ExtensionPoint>
        : <ExtensionPoint name="editor.save" context={zoneContext}>{primaryAction}</ExtensionPoint>}
      separatePrimaryAction={props.model.publishing}
      overflowAction={props.renderOverflow?.({
        busy: publishing,
        revealField: openField,
        registerActions,
        ...(props.workspace && props.allLocales && !editingDisabled && !publishing && props.workspace.locales.length > 1
          ? { copyMissing: () => setCopyMissingOpen(true) } : {}),
        ...(!props.readOnly && dashboardActions(props.model).duplicate && !props.onCloseGuard && !props.singleton && !props.model.upload && props.onDuplicateDraft
          ? { duplicateDraft: async () => {
            await flush()
            const values = form.getValues() as EditorData
            const duplicateLocale = props.locale ?? props.workspace?.sourceLocale ?? props.workspace?.locales[0]?.locale
            const localeIndex = props.workspace?.locales.findIndex(item => item.locale === duplicateLocale) ?? -1
            if (props.workspace && localeIndex < 0) throw new DashboardMessageError('errors.invalidLocale')
            const source = props.workspace
              ? localizedDocumentValues(props.model.fields, dataAt(values, 'shared'), dataAt(values, `translations.l${localeIndex}`))
              : values
            const data = await duplicateDocumentValues(props.model.fields, source, { features: richTextFeatures, loadFeatures: loadRichTextFeatures })
            setDuplicateInitialValues({ ...(duplicateLocale ? { locale: duplicateLocale } : {}), data })
          } } : {}),
        unpublish: async locale => { await submit('unpublish', locale) },
        ...(!props.readOnly && props.model.publishing ? { review: (opener: HTMLElement | null) => { reviewOpener.current = opener; setReviewOpen(true) } } : {}),
      })}
    />
  )
  return <EditorRuleTrace.Provider value={ruleTrace}><EditorProvider store={editorStore}>
  <EditorTitleScope model={props.model} workspace={props.workspace} locale={props.locale}>
  <ExtensionScope {...zoneContext}>
  <TargetRendererContext.Provider value={target => {
    if (target === 'editor.publish') return reviewOpen ? null : <>{editorialActions}{publishAction}</>
    if (target === 'editor.save') return reviewOpen && !props.model.publishing ? null : saveAction
    return null
  }}>
  <FormProvider {...form}><FormScope.Provider value={{ model: props.model, dirty: pendingEdits || unparsed || state === "failed" || state === "conflict", readOnly: !!editingDisabled || props.model.lifecycle?.actions?.update === false, locked: publishing || conflictDetected.current, submit: async () => { if (!editingDisabled && !publishing && !conflictDetected.current) await flush() } }}><GalleryFields.Provider value={galleries}><ReferenceGalleries.Provider value={referenceGalleries}><FieldFailures.Provider value={fieldFailures}>
    <EditorialFields.Provider value={{ filter: editorialFilter, workspace: Boolean(props.workspace), readOnly: editingDisabled,
      historyEpoch: () => historyEpoch.current,
      rowId: id => rowIdentities.current.get(id) ?? id,
      acknowledged: name => valueAt(acknowledged.current, name),
      published: (published.isSuccess && props.model.publishing && !props.readOnly) ? name => {
        const stablePath = editorialPath(name, Boolean(props.workspace), form.getValues)
        if (stablePath.includes(null)) return undefined
        const parts = name.split('.')
        const prefix = props.workspace ? parts.slice(0, parts[0] === 'translations' ? 2 : 1) : []
        return revisionValue(publishedValues, [...prefix, ...stablePath.filter((part): part is string => part !== null)])
      } : undefined,
      stored: name => {
        if (!props.workspace) return valueAt(props.document, name)
        const [scope, variant, ...path] = name.split('.')
        return scope === 'shared' ? valueAt(props.workspace.shared, name.slice(7))
          : valueAt(props.workspace.locales[Number(variant?.slice(1))]?.values, path.join('.'))
      },
      link: async key => {
        const url = new URL(props.fieldLinkBase ?? window.location.href, window.location.origin)
        if (props.allLocales) url.searchParams.set('locale', allLocaleOption)
        else if (props.locale) url.searchParams.set('locale', props.locale)
        url.hash = `field=${encodeURIComponent(key)}`
        await navigator.clipboard.writeText(url.href)
        dashboardToast.success(uiMessage('editor.document.copyFieldLinkSuccess'))
      },
    }}>
    {inspector ? <>
      {createPortal(renderToolbar(inspector.toggle, inspector.release !== undefined), inspector.toolbar)}
      {renderForm(inspector.release, inspector.refresh)}
    </> : <>
    <Page.Header>
    <ViewRegion name="header">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1">
      <Page.Heading><Page.Title className="min-w-0 max-w-full wrap-anywhere">{title}</Page.Title>{props.titleNavigation}</Page.Heading>
    </div>
    <InjectionZone name="document.header" context={zoneContext} />
    </ViewRegion>
    <Page.Actions><InjectionZone name="editor.toolbar" context={zoneContext} /></Page.Actions>
    {participants.length > 0 && <div role="status" aria-live="polite">
      {participants.map(person => t('editor.document.presence.editing', { name: person.name, locale: props.locale ?? '' })).join(' · ')}
    </div>}
    <ViewRegion name="toolbar">
    <Page.Toolbar>
    {props.model.presentation && schema?.presentationUrl && (schema.administrator || schema.permissions?.includes('presentation:use')) ? <Presentation
          panel={schema.administrator ? schema : undefined} participants={participants} locked={state === 'conflict'}
          endpoint={new URL('/api/presentation', schema.presentationUrl).toString()}
          model={props.model.id} documentId={props.document.id} revision={version.current}
          {...(schema.presentationBreakpoints ? { breakpoints: schema.presentationBreakpoints } : {})}
          onOpenChange={setPresentationOpen}
          renderToolbar={renderToolbar}
          renderForm={renderForm} locale={props.locale}
          onFocusField={focusField}
          onMessage={message => {
            if (message.type === 'navigate' && message.model && message.params && props.onOpenPresentationDocument) {
              const params = Object.fromEntries(Object.entries(message.params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
              void fetch(props.client.recoveryEndpoint + '/presentation', {
                method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'resolve', model: message.model, params,
                  locale: props.locale ?? props.document.locale ?? schema.defaultLocale ?? 'en' }),
              }).then(async response => {
                if (!response.ok) return
                const result: unknown = await response.json()
                if (result && typeof result === 'object' && 'documentId' in result && typeof result.documentId === 'string') {
                  if (message.model === props.model.id && result.documentId === props.document.id) return
                  props.onOpenPresentationDocument?.(message.model!, result.documentId,
                    props.locale ?? props.document.locale ?? schema.defaultLocale ?? 'en')
                }
              }).catch(() => undefined)
            }
          }}
          onIssueToken={async (perspective, surface, shareOptions) => {
            const response = await fetch(props.client.recoveryEndpoint + '/presentation', {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'issue', mode: surface, model: props.model.id,
                documentId: props.document.id, locale: props.locale ?? props.document.locale ?? schema.defaultLocale ?? 'en',
                perspective, ...(shareOptions?.password ? { password: shareOptions.password } : {}),
                ...(shareOptions?.useLimit ? { useLimit: shareOptions.useLimit } : {}) }),
            })
            if (!response.ok) throw new Error('Unable to issue a Presentation token')
            const result: unknown = await response.json()
            if (!result || typeof result !== 'object' || !('token' in result) || typeof result.token !== 'string') {
              throw new Error('Invalid Presentation token response')
            }
            return result.token
          }}
          onListShares={async () => {
            const response = await fetch(props.client.recoveryEndpoint + '/presentation', {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'list' }),
            })
            if (!response.ok) throw new Error('Unable to list Presentation shares')
            const result: unknown = await response.json()
            if (!result || typeof result !== 'object' || !('shares' in result) || !Array.isArray(result.shares)) throw new Error('Invalid Presentation share response')
            return result.shares.filter(isPresentationShare)
          }}
          onRevokeShare={async jti => {
            const response = await fetch(props.client.recoveryEndpoint + '/presentation', {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'revoke', jti }),
            })
            if (!response.ok) throw new Error('Unable to revoke Presentation share')
          }} /> : renderToolbar()}</Page.Toolbar></ViewRegion>
    </Page.Header>
    <Page.Body>{presentationOpen ? null : <><Page.Content>
    <ExtensionPoint name="editor.preview">{props.assetPreview}</ExtensionPoint>
    <div className="min-w-0 w-full">
      {documentForm}
    </div>
    {message && <Text size="small" className="wrap-anywhere text-ui-fg-error" role="alert">{message}</Text>}
    {validationSummary.length > 0 && <Container role="region" aria-labelledby="editor-validation-summary" className="grid gap-2">
      <Text id="editor-validation-summary" size="small">{t('editor.document.validationSummary', { count: validationSummary.length })}</Text>
      <ul className="grid gap-1">
        {validationSummary.map((item, index) => <li key={`${item.key}:${index}`} className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="ghost" className="min-w-0 justify-start" onClick={() => openField(item.key)}>{item.label}</Button>
          <Text size="xsmall" className="min-w-0 text-ui-fg-subtle">{item.description}</Text>
        </li>)}
      </ul>
    </Container>}
    {issues.length > 0 && <Container>
      <Text size="small">{t('editor.document.publicationValidation')}</Text>
      <ul className="mt-2 grid gap-2">
        {issues.map((issue, index) => <li key={index} className="flex flex-wrap items-center gap-2">
          <Text size="small"><strong className="font-normal">{issue.locale ? localeName(issue.locale, props.localeMetadata) : t('common.status.shared')}</strong> · {fieldIssueMessage(t, issue)}</Text>
          {!props.allLocales && issue.locale && issue.locale !== props.locale
            ? <Button type="button" variant="secondary" size="sm" onClick={() => props.onOpenLocale?.(issue.locale!)}><Icon icon={icons.action.openExternal} />{t('editor.document.openLocale')}</Button>
            : integrityFieldKey(issue) && <Button type="button" variant="secondary" size="sm" onClick={() => openField(integrityFieldKey(issue)!)}><Icon icon={icons.action.move} />{t('editor.document.outline.jump')}</Button>}
        </li>)}
      </ul>
    </Container>}
    <InjectionZone name="editor.footer" context={zoneContext} />
    <InjectionZone name="document.footer" context={zoneContext} />
    </Page.Content>
    <Page.Aside>
      <Slot name="page.aside" />
      <ExtensionPoint name="editor.metadata" />
      {navigationOpen && <>
        <InjectionZone name="document.aside.before" context={zoneContext} />
        <InjectionZone name="document.aside" context={zoneContext} />
        <InjectionZone name="document.inspector" context={zoneContext} />
        <DocumentNavigation root={formElement.current} active={activeField} filter={editorialFilter} onFilter={setEditorialFilter}
        inspector={{ client: props.client, model: props.model, document: props.document, locale: props.allLocales ? undefined : props.locale, coverage: props.coverage, readOnly: props.readOnly }}
        onReveal={openField} onClose={() => {
          preferences.setOutlineOpen(false)
          requestAnimationFrame(() => navigationTrigger.current?.focus({ preventScroll: true }))
        }} />
        <InjectionZone name="document.aside.after" context={zoneContext} />
        </>}
    </Page.Aside></>}
    </Page.Body>
    </>}
    </EditorialFields.Provider>
    {duplicateInitialValues && <CreateDocumentForm key={`${props.model.id}:${duplicateInitialValues.locale ?? ''}`} model={props.model} client={props.client} locale={duplicateInitialValues.locale} localeMetadata={props.localeMetadata}
      duplicate initialValues={duplicateInitialValues.data} modal={{ title: t('editor.document.duplicateDraft'), confirmUnsaved: true,
        discardDescription: t('editor.document.discardDuplicateValues'), dismiss: () => setDuplicateInitialValues(undefined), restoreFocus: () => undefined }}
      onCreated={document => props.onDuplicateDraft?.(document)} />}
    {copyMissingOpen && props.workspace && <FocusModal open onOpenChange={open => { if (!open && !copyMissingBusy) setCopyMissingOpen(false) }}>
      <FocusModal.Content>
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('localization.copyMissingTitle')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body>
          <div className="mx-auto grid max-w-xl gap-4 px-4 py-6 sm:px-6">
            <FocusModal.Description className="text-ui-fg-subtle">{t('localization.copyMissingDescription')}</FocusModal.Description>
            <label className="grid gap-1.5"><Text size="small">{t('localization.sourceLocale')}</Text>
              <Select value={copyMissingSource} onValueChange={setCopyMissingSource} disabled={copyMissingBusy}>
                <Select.Trigger aria-label={t('localization.sourceLocale')}><Select.Value /></Select.Trigger><Select.Content>
                  {props.workspace.locales.map(item => <Select.Item key={item.locale} value={item.locale}><LocaleLabel locale={item.locale} metadata={props.localeMetadata} /></Select.Item>)}
                </Select.Content>
              </Select>
            </label>
            <label className="grid gap-1.5"><Text size="small">{t('localization.targetLocale')}</Text>
              <Select value={copyMissingTarget} onValueChange={setCopyMissingTarget} disabled={copyMissingBusy}>
                <Select.Trigger aria-label={t('localization.targetLocale')}><Select.Value /></Select.Trigger><Select.Content>
                  {props.workspace.locales.filter(item => item.locale !== copyMissingSource).map(item => <Select.Item key={item.locale} value={item.locale}><LocaleLabel locale={item.locale} metadata={props.localeMetadata} /></Select.Item>)}
                </Select.Content>
              </Select>
            </label>
          </div>
        </FocusModal.Body>
        <FocusModal.Footer>
          <FocusModal.Close asChild><Button type="button" variant="secondary" disabled={copyMissingBusy}>{t('common.actions.cancel')}</Button></FocusModal.Close>
          <Button type="button" disabled={copyMissingBusy || !copyMissingSource || !copyMissingTarget || copyMissingSource === copyMissingTarget}
            loading={copyMissingBusy} onClick={() => void copyMissingLocalizedValues()}><Icon icon={icons.action.copy} />{t('localization.copyMissingAction')}</Button>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>}
    {recoveryEligible && (recoveryWarning || unparsed) && saveStatus !== 'saved' && <Text size="small" role="status" className="text-ui-fg-subtle">{t('editor.document.discardRecovery')}</Text>}
    {recoveryAvailable && recoveryRecords.length > 0 && <div className="grid gap-2 rounded-md border border-ui-border-base p-3">
      <Text size="small">{t('editor.document.recoveredDrafts')}</Text>
      {recoveryRecords.map(record => <div key={record.id} className="flex flex-wrap items-center gap-2">
        <Text size="xsmall" className="me-auto text-ui-fg-subtle">{t('editor.document.recoverySnapshot', { date: formatDate(new Date(record.updated).toISOString(), i18n.language), count: record.entries.length, version: record.version })}</Text>
        <Button type="button" size="sm" variant="secondary" disabled={hasPendingEdits()} onClick={() => {
          setConflictRound(round => round + 1)
          setRecoveryRecord(record)
        }}><Icon icon={icons.action.preview} />{t('editor.document.reviewRecovery')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={async () => {
          if (!await prompt(t => ({ title: t('editor.document.recoveryDiscardTitle'), description: t('editor.document.recoveryDiscardDescription'), confirmText: t('common.actions.discard'), confirmIcon: icons.action.discard, variant: 'danger', cancelText: t('common.actions.keep') }))) return
          try { await discardRecovery(record.id); setRecoveryRecords(records => records.filter(item => item.id !== record.id)) }
          catch { dashboardToast.error(uiMessage('editor.document.recoveryDiscardFailed')) }
        }}><Icon icon={icons.action.discard} />{t('common.actions.discard')}</Button>
      </div>)}
    </div>}
    {reviewOpen && <ReviewChanges model={props.model} title={title} control={form.control} baseline={publishedValues}
      savedValues={acknowledged.current} storedValues={props.workspace ? workspaceValues(props.workspace, props.workspace) : props.document} scopes={reviewScopes}
      published={published.data} pending={published.isPending} error={published.error}
      metadata={props.localeMetadata} renderValue={props.renderLocalizationValue}
      remember={rememberReviewedValues} onRetry={() => void published.refetch()}
      onClose={() => { if (!publishing) setReviewOpen(false) }}
      onNavigate={change => { reviewOpener.current = null; setReviewOpen(false); openField(change.key) }}
      onCloseAutoFocus={event => {
        event.preventDefault()
        if (reviewOpener.current?.isConnected) reviewOpener.current.focus({ preventScroll: true })
      }}
      onRevert={change => void revertReviewedField(change)}
      canRevert={change => !editingDisabled && !publishing && state !== 'conflict' && canRevertReviewedField(change)}
      actionError={message}
      footer={published.isSuccess ? primaryAction : undefined} />}
    {(conflictOpen || recoveryRecord) && (() => {
      const result = remoteDraft.data
      const remoteVersion = result?.workspace?.version ?? result?.document?.version
      const layout = props.workspace
      const remote = layout ? workspaceValues(layout, result?.workspace) : result?.document ? documentData(props.model, result.document) : {}
      const scopes = revisionScopes(layout)
      const changes = recoveryRecord ? recoveryChanges(recoveryRecord, props.model, scopes)
        : revisionChanges(props.model, acknowledged.current, form.getValues(), scopes, true)
      const remoteChanges = result && !recoveryRecord ? revisionChanges(props.model, acknowledged.current, remote, scopes) : []
      const localKeys = new Set(changes.map(change => change.key))
      const remoteOnly = remoteChanges.filter(change => !localKeys.has(change.key))
      const locales = new Set(result?.workspace?.locales.filter(item => item.values !== null).map(item => item.locale))
      return <ConflictResolution key={conflictRound} title={recoveryRecord ? t('editor.document.recoveryReviewTitle') : undefined} changes={changes} remote={remote} remoteOnly={remoteOnly} metadata={props.localeMetadata}
        recoveryVersion={recoveryRecord?.version} latestVersion={remoteVersion}
        authorize={change => !change.scope.locale || locales.has(change.scope.locale)}
        onRetry={remoteDraft.isError ? () => void remoteDraft.refetch() : undefined}
        onManual={recoveryRecord ? undefined : change => { setConflictOpen(false); openField(change.key) }}
        blocked={remoteDraft.isFetching ? t('editor.document.loadingLatestVersion') : (remoteDraft.error ? dashboardErrorMessage(t, remoteDraft.error) : undefined)
          ?? (remoteVersion === undefined ? t('editor.document.latestDraftUnavailable') : unparsed ? t('editor.document.fixFieldErrorsBeforeResolving') : undefined)}
        onClose={() => { setConflictOpen(false); setRecoveryRecord(undefined) }} onResolve={async keep => {
          if (remoteVersion === undefined) return
          if (recoveryRecord && (propsRef.current.recoveryIdentity !== recoveryOwner || hasPendingEdits())) {
            throw new DashboardMessageError('editor.document.recoveryContextChanged')
          }
          try { await resolveConflict(keep, changes, remote, remoteVersion, locales, result?.document) }
          catch (error) {
            if (recoveryRecord) {
              setRecoveryRecord(undefined)
              if (conflictDetected.current) setConflictOpen(true)
            }
            throw error
          }
          if (recoveryRecord) {
            try { await discardRecovery(recoveryRecord.id); setRecoveryRecords(records => records.filter(record => record.id !== recoveryRecord.id)) }
            catch { dashboardToast.error(uiMessage('editor.document.recoveryRemoveFailed')) }
            setRecoveryRecord(undefined)
          }
        }} />
    })()}
    {props.commentsEnabled && <CommentsDrawer key={commentSession} fields={props.model.fields} {...commentIdentity}
      client={props.client} context={commentContext} allowWrite={!editingDisabled}
      metadata={props.localeMetadata} onContextChange={setCommentContext} opener={commentOpener}
      canRevealField={anchor => anchor.scope !== 'localized' || Boolean(props.allLocales || anchor.locale === props.locale)}
      onRevealField={anchor => openField(JSON.stringify([
        anchor.scope === 'localized' ? anchor.locale : null,
        ...anchor.path.map(part => part.startsWith('@') ? part.split(':')[0] : part),
      ]))}
      linkBase={() => {
        const url = new URL(props.fieldLinkBase ?? window.location.href, window.location.origin)
        url.searchParams.set('stage', commentStage)
        if (props.allLocales) url.searchParams.set('locale', allLocaleOption)
        else if (props.locale) url.searchParams.set('locale', props.locale)
        return url
      }} />}
  </FieldFailures.Provider></ReferenceGalleries.Provider></GalleryFields.Provider></FormScope.Provider></FormProvider>
  </TargetRendererContext.Provider>
  </ExtensionScope>
  </EditorTitleScope></EditorProvider></EditorRuleTrace.Provider>
}

function historyExcluded(field: DashboardField): boolean {
  return field.trackChanges === false || Boolean(field.fields?.some(historyExcluded) || field.blocks?.some(block => block.fields.some(historyExcluded)))
}

function ReviewChanges({ model, title, control, baseline, savedValues, storedValues, scopes, published, pending, error, metadata, remember, onRetry, onClose, onNavigate, onCloseAutoFocus, onRevert, canRevert, actionError, footer, renderValue }: {
  model: DashboardModel; title: ReactNode; control: Control<FieldValues>; baseline: EditorData; savedValues: EditorData; storedValues: EditorData; scopes: readonly RevisionScope[]
  published: DashboardDocumentResult | null | undefined; pending: boolean; error: Error | null; metadata: DashboardBootstrap['localeMetadata']
  remember(values: EditorData): void; onRetry(): void; onClose(): void; onNavigate(change: RevisionChange): void; onRevert(change: RevisionChange): void
  onCloseAutoFocus(event: Event): void
  canRevert(change: RevisionChange): boolean; actionError: string | undefined; footer: ReactNode; renderValue: Parameters<import('../../extensions/model-contributions.js').DashboardModelContributions['content']['RevisionChangeList']>[0]['renderValue']
}) {
  const { RevisionChangeList, revisionChanges, revisionValue } = useModelContributions('content')
  const { t } = useTranslation('dashboard')
  const values = useWatch({ control }) as EditorData
  const changes = useMemo(() => pending || error ? [] : revisionChanges(model, baseline, values, scopes), [baseline, error, model, pending, scopes, values])
  const unsaved = useMemo(() => new Set(revisionChanges(model, savedValues, values, scopes, true).map(change => change.key)), [model, savedValues, scopes, values])
  useEffect(() => { if (!pending && !error) remember(structuredClone(values)) }, [error, pending, remember, values])
  const publishedLocales = published?.workspace?.locales.filter(variant => variant.values !== null) ?? []
  const sharedImpact = changes.some(change => change.scope.shared) && publishedLocales.some(variant => !scopes.some(scope => scope.locale === variant.locale))
  return <FocusModal open onOpenChange={open => { if (!open) onClose() }}>
    <FocusModal.Content onCloseAutoFocus={onCloseAutoFocus}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('editor.document.reviewChanges')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0">
        <div className="mx-auto max-w-[920px] px-6 py-5">
          <Heading level="h2">{title}</Heading>
          <FocusModal.Description className="text-ui-fg-subtle">{t('editor.document.compareDraftDescription')}</FocusModal.Description>
          {actionError && <Text role="alert" size="small" className="mt-2 text-ui-fg-error">{actionError}</Text>}
          {pending ? <Text size="small" role="status">{t('editor.document.loadingPublished')}</Text> : error ? <div className="mt-4 flex items-center gap-2"><Text role="alert" size="small">{t('editor.document.publishedLoadFailed')}</Text><Button type="button" size="sm" variant="secondary" onClick={onRetry}><Icon icon={icons.action.refresh} />{t('common.actions.retry')}</Button></div> : <>
            {!published?.document && !publishedLocales.length && <Text size="small" className="mt-3">{t('editor.document.noPublishedVersion')}</Text>}
            <Text size="small" className="mt-3">{t('editor.document.changeSummary', { changed: changes.length, shared: changes.filter(change => change.scope.shared).length, unsaved: unsaved.size })}</Text>
            {published?.workspace && <div className="mt-3 grid gap-1">{scopes.flatMap(scope => {
              if (!scope.locale) return []
              const variant = published.workspace?.locales.find(item => item.locale === scope.locale)
              const hasWorking = Object.values((revisionValue(values, scope.key.split('.')) ?? {}) as EditorData).length > 0
              const status = variant?.values !== null && variant?.values !== undefined
                ? changes.some(change => change.scope.locale === scope.locale || change.scope.shared) ? t('editor.document.publishedWithChanges') : t('common.status.published')
                : hasWorking ? t('editor.document.unpublishedTranslation') : t('editor.document.missingTranslation')
              return [<Text key={scope.locale} size="xsmall" className="flex items-center gap-2 text-ui-fg-subtle"><LocaleLabel locale={scope.locale} metadata={metadata} /> · {status}</Text>]
            })}</div>}
            {sharedImpact && <Text size="small" className="text-ui-fg-subtle">{t('editor.document.reviewSharedScope')}</Text>}
            <RevisionChangeList changes={changes} metadata={metadata} before={t('editor.fields.publishedValue')} after={t('editor.fields.workingValue')} renderValue={renderValue} actions={change => <div className="flex flex-wrap items-center gap-2">
              <Text size="xsmall" className="me-auto text-ui-fg-subtle">{unsaved.has(change.key) ? t('editor.fields.unsavedLocalValue')
                : change.field.defaultValue !== undefined && revisionValue(storedValues, change.name.split('.')) === undefined && equalContent(change.after, change.field.defaultValue)
                  ? t('editor.fields.schemaDefault') : t('editor.fields.savedDraftValue')}</Text>
              <Button type="button" size="sm" variant="ghost" onClick={() => onNavigate(change)}><Icon icon={icons.action.move} />{t('editor.document.outline.jump')}</Button>
              {canRevert(change) && <Button type="button" size="sm" variant="secondary" onClick={() => onRevert(change)}><Icon icon={icons.action.restore} />{t('editor.document.revertChange')}</Button>}
            </div>} />
          </>}
        </div>
      </FocusModal.Body>
      {footer && <FocusModal.Footer>{footer}</FocusModal.Footer>}
    </FocusModal.Content>
  </FocusModal>
}

type WorkspaceFilter = 'all' | 'missing' | 'incomplete' | 'review-needed' | 'not-reviewed'
export type WorkspaceFilters = { filter: WorkspaceFilter; hiddenLocales: ReadonlySet<string>; fields?: EditorialFilter }
const defaultWorkspaceFilters: WorkspaceFilters = { filter: 'all', hiddenLocales: new Set() }

function ToolbarPublicationStatus({ status, locales, readOnly }: {
  status: LocalizationVariant['status']
  locales?: readonly LocalizationVariant[] | undefined
  readOnly: boolean
}) {
  const { t } = useTranslation('dashboard')
  if (!locales?.length) return <DocumentStatus status={status} />
  const published = locales.filter(locale => locale.published).length
  if (published === 0) return <DocumentStatus status={readOnly || !locales.some(locale => locale.status !== 'missing') ? 'missing' : 'draft'} />
  if (published < locales.length) return <StatusBadge color="orange">{t('editor.document.partialPublication')}</StatusBadge>
  return <DocumentStatus status={!readOnly && locales.some(locale => locale.status === 'modified') ? 'modified' : 'published'} />
}

type TranslationSnapshot = { values: EditorData; version: number }
type TranslationModalProps = {
  onReview?: (() => void) | undefined
  workspace: LocalizationWorkspace
  model: DashboardModel
  client: DashboardClient
  readOnly: boolean
  metadata?: DashboardBootstrap['localeMetadata']
  preferenceScope?: string | undefined
  prepare?(): Promise<TranslationSnapshot>
  persist?(locale: string, values: EditorData, expected: number, order: string[]): Promise<TranslationSnapshot>
  preview?: ((field: DashboardField, value: unknown, locale?: string) => ReactNode) | undefined
}

function translationRows(fields: readonly DashboardField[], prefix = '', parent = '', inherited: WorkspaceCondition[] = []) {
  type Row = { id: string; label: string; field: DashboardField; conditions: WorkspaceCondition[] }
  const rows: Row[] = []
  for (const field of orderedFields(fields)) {
    const id = prefix + field.name
    const label = parent + (field.label ?? humanize(field.name))
    const conditions = field.admin?.condition ? [...inherited, { path: id, condition: field.admin.condition }] : inherited
    if (field.type === 'group') rows.push(...translationRows(field.fields ?? [], id + '.', label + ' / ', conditions))
    else if (field.localized) rows.push({ id, label, field, conditions })
  }
  return rows
}

export function TranslationsModal(props: TranslationModalProps) {
  const { t } = useTranslation('dashboard')
  const outer = useFormContext()
  const toast = useDashboardToast()
  const [session, setSession] = useState<TranslationSnapshot>()
  const opening = useRef(false)
  const opener = useRef<HTMLButtonElement>(null)
  const open = async () => {
    if (opening.current) return
    opening.current = true
    try { setSession(props.prepare ? await props.prepare() : { values: structuredClone(outer.getValues()), version: 0 }) }
    catch (error) { toast.error(error instanceof Error ? error : uiMessage('errors.unexpected')) }
    finally { opening.current = false }
  }
  return <>
    <Tooltip content={t('localization.translations')}><IconButton ref={opener} type="button" size="small" variant="ghost"
      aria-label={t('localization.translations')} aria-haspopup="dialog" onClick={() => void open()}><Icon icon={icons.localization.translation} /></IconButton></Tooltip>
    {session && <TranslationSheet {...props} initial={session} dismiss={() => setSession(undefined)} restore={() => opener.current?.focus()} />}
  </>
}

function TranslationSheet({ initial, onReview, dismiss, restore, workspace, model, client, readOnly, metadata, preferenceScope, persist, preview }: TranslationModalProps & {
  initial: TranslationSnapshot; dismiss(): void; restore(): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const prompt = useDashboardPrompt()
  const form = useForm<FieldValues>({ defaultValues: structuredClone(initial.values) })
  const values = useWatch({ control: form.control })
  const baseline = useRef(structuredClone(initial))
  const [order] = useState(() => workspace.locales.map(item => item.locale))
  const [layout, saveLayout] = useTranslationGridPreference(preferenceScope, model.id)
  const available = groupedLocales(order.filter(code => workspace.locales.some(item => item.locale === code)), metadata)
  const visible = visibleLanguages(available, layout.visible)
  const [search, setSearch] = useState('')
  const source = workspace.sourceLocale && available.includes(workspace.sourceLocale)
    ? workspace.sourceLocale : workspace.locales.find(item => item.started && available.includes(item.locale))?.locale ?? available[0]
  const showAll = () => { setSearch(''); saveLayout({ ...layout, visible: undefined }) }
  const [detail, setDetail] = useState<{ row: string; code: string }>()
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [failure, setFailure] = useState('')
  const features = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const prepareValue = async (field: DashboardField, value: unknown) => withTemporaryStructureIds(field, await prepareEditorialValue(field, value, { features, loadFeatures }))
  const rows = useMemo(() => translationRows(model.fields), [model.fields])
  const pathFor = (code: string) => 'translations.l' + order.indexOf(code)
  const changed = order.filter(code => Object.keys(scopePatch(model.fields, dataAt(baseline.current.values, pathFor(code)), dataAt(values, pathFor(code)), true)).length)
  const hidden = available.filter(code => !visible.includes(code))
  const hiddenErrors = hidden.filter(code => valueAt(form.formState.errors, pathFor(code)))
  const attention = hidden.filter(code => changed.includes(code) || hiddenErrors.includes(code))
  const dirty = Boolean(changed.length || hasUnparsedField(form.formState.errors))
  const mayLeave = async () => !locked.current && (!dirty || await prompt(t => ({
    title: t('editor.document.leaveUnsavedTitle'), description: t('editor.document.leaveUnsavedDescription'),
    confirmText: t('common.actions.discard'), confirmIcon: icons.action.discard, cancelText: t('editor.document.keepEditing'), variant: 'danger',
  })))
  useBlocker({ shouldBlockFn: async () => !(await mayLeave()), enableBeforeUnload: () => dirty || locked.current })
  const close = async () => { if (await mayLeave()) dismiss() }
  const commit = async () => {
    if (readOnly || locked.current) return
    locked.current = true
    setBusy(true)
    setFailure('')
    let saving = ''
    try {
      if (hiddenErrors.length || hasUnparsedField(form.formState.errors) || !await form.trigger()) throw new DashboardMessageError('editor.document.fixFieldsBeforeSave')
      for (const code of changed) {
        saving = code
        const path = pathFor(code)
        const next = structuredClone(dataAt(form.getValues(), path))
        const ack = persist ? await persist(code, next, baseline.current.version, order) : { values: next, version: 0 }
        writeAt(baseline.current.values, path, structuredClone(ack.values))
        baseline.current.version = ack.version
        form.setValue(path, structuredClone(ack.values))
      }
      form.reset(structuredClone(baseline.current.values))
    } catch (error) {
      setFailure([saving && localeName(saving, metadata), dashboardErrorMessage(t, error)].filter(Boolean).join(' · '))
    } finally { locked.current = false; setBusy(false) }
  }
  const variants = new Map(workspace.locales.map(item => [item.locale, item]))
  const reviewSaved = async (locale: string, entries: { field: string; baseline: string }[]) => {
    const [first, ...additional] = entries
    const expectedVersion = workspace.version
    if (!first || locked.current || dirty || readOnly || !expectedVersion || expectedVersion !== baseline.current.version) return
    locked.current = true
    setBusy(true)
    try {
      if (!await prompt(t => ({ title: t('editor.document.reviewTranslation'),
        description: t('editor.document.reviewConfirm', { source, locale, fields: entries.map(entry => rows.find(row => row.id === entry.field)?.label ?? entry.field).join(', ') }),
        confirmText: t('editor.document.reviewBatch', { amount: entries.length }), confirmIcon: icons.action.save, cancelText: t('common.actions.cancel'),
      }))) return
      await client.reviewTranslation(model.id, workspace.id, { locale, expectedVersion, ...first, additional })
      setFailure('')
      onReview?.()
    } catch (error) { setFailure(dashboardErrorMessage(t, error)) }
    finally { locked.current = false; setBusy(false) }
  }
  const detailRow = rows.find(row => row.id === detail?.row)
  const label = t('localization.grid.title', { model: model.labels?.singular ?? model.label })
  return <FormProvider {...form}><FocusModal open onOpenChange={open => { if (!open) void close() }}>
    <FocusModal.Content onCloseAutoFocus={event => { event.preventDefault(); restore() }} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.target instanceof Element && event.target.closest('[role=dialog]') !== event.currentTarget) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void commit() }
    }}>
      <FocusModal.Header><FocusModal.Title>{label}</FocusModal.Title></FocusModal.Header>
      <FocusModal.Description className="sr-only">{t('localization.grid.description')}</FocusModal.Description>
      {failure && <Text role="alert" size="small" className="shrink-0 border-b border-ui-border-base bg-ui-tag-red-bg px-4 py-2 text-ui-tag-red-text">{failure}</Text>}
      {available.length > 1 && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ui-border-base px-4 py-2">
        <Popover onOpenChange={() => setSearch('')}>
          <Popover.Trigger asChild><Button type="button" variant="secondary" size="sm" disabled={busy}>
            {t('localization.grid.languages')} ({visible.length}/{available.length})
          </Button></Popover.Trigger>
          <Popover.Content>
            <SearchInput autoFocus aria-label={t('localization.grid.searchLanguages')}
              value={search} onChange={event => setSearch(event.target.value)} />
            <Button type="button" size="sm" variant="secondary" onClick={showAll}>{t('localization.allLocales')}</Button>
            <div className="max-h-60 overflow-y-auto">
              {available.map(code => {
                const language = localeName(code, metadata, i18n.language)
                if (!(language + ' ' + code).toLowerCase().includes(search.trim().toLowerCase())) return null
                const checked = visible.includes(code)
                return <label key={code} className="flex cursor-pointer items-center gap-2 px-2 py-1.5 txt-small">
                  <Checkbox checked={checked} disabled={checked && visible.length === 1} aria-label={language + ' (' + code + ')'}
                    onCheckedChange={include => {
                      const next = available.filter(id => id === code ? include : visible.includes(id))
                      if (next.length) saveLayout({ ...layout, visible: next.length === available.length ? undefined : next })
                    }} />
                  <LocaleLabel locale={code} metadata={metadata} label={language} />{code}
                  {source === code && <span className="text-ui-fg-subtle">{t('localization.grid.source')}</span>}
                </label>
              })}
            </div>
          </Popover.Content>
        </Popover>
        {attention.length > 0 && <Button type="button" size="sm" variant="secondary" onClick={showAll}>
          {t('localization.grid.reveal', { count: attention.length })}
        </Button>}
      </div>}
      {workspace.sourceLocale && <details className="max-h-44 shrink-0 overflow-auto px-4 py-2 txt-small">
        <summary className="cursor-pointer">{t('editor.document.originalOnly')}</summary>
        {visible.map(code => {
          const variant = variants.get(code)
          const entries = Object.entries(variant?.reviews ?? {}).flatMap(([field, review]) =>
            review.baseline && review.status !== 'up-to-date' ? [{ field, baseline: review.baseline }] : []).slice(0, 100)
          return variant?.coverage && <div key={code} className="flex flex-wrap items-center gap-2 py-1">
            {localeName(code, metadata, i18n.language)} · {t('editor.document.coverage', { ...variant.coverage })}
            {!readOnly && entries.length > 0 && <Button type="button" size="sm" variant="secondary"
              disabled={dirty || busy || workspace.version !== baseline.current.version} onClick={() => void reviewSaved(code, entries)}>
              {t('editor.document.reviewBatch', { amount: entries.length })}
            </Button>}
          </div>
        })}
      </details>}
      <EditorialGrid label={label} rows={rows} layout={layout} onLayoutChange={saveLayout} columns={visible.map(code => {
        const language = localeName(code, metadata, i18n.language)
        return { id: code, label: language, header: <LocaleLabel locale={code} metadata={metadata} label={language} size={20} /> }
      })}
        renderCell={(id, code, position) => {
          const row = rows.find(item => item.id === id)!
          const name = pathFor(code) + '.' + id
          const disabled = row.conditions.some(({ path, condition }) => !evaluateCondition(condition, leaf => {
            const key = resolveConditionPath(path, leaf.field)
            const local = valueAt(values, pathFor(code) + '.' + key)
            return local === undefined ? valueAt(values, 'shared.' + key) : local
          }))
          const value = valueAt(values, name)
          const src = source && source !== code ? valueAt(values, pathFor(source) + '.' + id) : undefined
          return disabled ? <EditorialGridCell position={position}><span aria-label={t('errors.methodUnavailable')}>—</span></EditorialGridCell>
            : <TranslationCell position={position} field={row.field} name={name} label={row.label + ' — ' + localeName(code, metadata)}
            readOnly={readOnly || busy} preview={Array.isArray(value) ? t('localization.grid.items', { count: value.length }) : displayValue(value, t)}
            onFocus={() => setDetail({ row: id, code })} {...(!source || src == null || readOnly || busy ? {} : { onCopySource: async () => {
              if (value != null && !await prompt(t => ({ title: t('localization.copyOverwriteTitle', { field: row.label }), description: t('localization.copyOverwriteDescription', { source: localeName(source, metadata), target: localeName(code, metadata) }), confirmText: t('localization.copyValue'), confirmIcon: icons.action.copy, cancelText: t('common.actions.cancel') }))) return
              try { form.setValue(name, await prepareValue(row.field, src), { shouldDirty: true }) } catch(error) { setFailure(dashboardErrorMessage(t,error)) }
            } })} />
        }} />
      {!readOnly && <FocusModal.Footer>
        <Button type="button" disabled={!dirty} loading={busy} onClick={() => void commit()}><Icon icon={icons.action.save} />{t('common.actions.saveChanges')}</Button>
      </FocusModal.Footer>}
    </FocusModal.Content>
    {detail && detailRow && variants.has(detail.code) && <FieldFocusModal label={detailRow.label + ' — ' + localeName(detail.code,metadata)} readOnly={readOnly || busy}
      canClose={() => !hasUnparsedField(form.formState.errors)} onClose={() => setDetail(undefined)} restoreFocus={() => {
        const row = rows.indexOf(detailRow)
        document.querySelector<HTMLElement>(`[data-slot="editorial-grid"] [data-grid-row="${row}"][data-grid-language="${CSS.escape(detail.code)}"]`)?.focus()
      }}>
      <LocalizedField field={detailRow.field} name={pathFor(detail.code) + '.' + detail.row} path={detail.row} conditions={detailRow.conditions}
        workspace={workspace} variant={variants.get(detail.code)!} hidden={false} filter="all" single model={model} client={client} metadata={metadata}
        readOnly={readOnly || busy} renderValue={preview} />
    </FieldFocusModal>}
  </FocusModal></FormProvider>
}

export function LocalizationFields({ workspace, filters = defaultWorkspaceFilters, referenceLocale, singleLocale, onFieldHistory, model, client, metadata, readOnly, disabled, renderValue, flush, onReview, comments, activeTab, onTabChange }: {
  workspace: LocalizationWorkspace
  filters?: WorkspaceFilters
  referenceLocale?: string | undefined
  singleLocale?: string | undefined
  onFieldHistory?: ((path: string, localized: boolean, locale?: string, identity?: readonly string[]) => void) | undefined
  model: DashboardModel
  client: DashboardClient
  metadata?: DashboardBootstrap['localeMetadata']
  readOnly: boolean
  disabled?: boolean | undefined
  renderValue?: ((field: DashboardField, value: unknown, locale?: string) => ReactNode) | undefined
  flush?: () => Promise<DashboardDocument>
  onReview?: (() => void) | undefined
  comments?: FieldComments | undefined
  activeTab: string
  onTabChange(id: string): void
}) {
  const { TranslateDocumentControl } = useModelContributions('localization')
  const headingPrefix = useId()
  const { errors } = useFormState()
  const { filter, hiddenLocales } = filters
  const features = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const [fieldRequest, setFieldRequest] = useState<{ readonly id: number; readonly field: string; readonly sourceLocale: string; readonly targetLocale: string }>()
  const fieldRequestId = useRef(0)
  const requestFieldTranslation = (field: string, sourceLocale: string, targetLocale: string) => {
    setFieldRequest({ id: ++fieldRequestId.current, field, sourceLocale, targetLocale })
  }
  const anchor = workspace.locales.findIndex(item => item.locale === (singleLocale ?? referenceLocale))
  const render = (field: DashboardField, path: string, inherited: readonly WorkspaceCondition[] = []): ReactNode => {
    const condition = field.admin?.condition
    const conditions = condition ? [...inherited, { path, condition, description: field.admin?.conditionDescription }] : inherited
    if (field.type === 'group') {
      const groupAnchor: CommentAnchor | undefined = !field.localized ? { scope: 'shared', path: path.split('.') }
        : singleLocale ? { scope: 'localized', path: path.split('.'), locale: singleLocale } : undefined
      return <WorkspaceFieldGroup key={path} field={field} path={path} readOnly={readOnly || Boolean(disabled)}
        variantCount={workspace.locales.length} comments={comments} anchor={groupAnchor}>
        {renderAdminFields(field.fields ?? [], child => render(child, `${path}.${child.name}`, conditions), 'h4')}
      </WorkspaceFieldGroup>
    }
    if (!field.localized) return workspace.shared !== null && <SharedWorkspaceField key={path}
      field={field} path={path} conditions={conditions} contained={!singleLocale} anchor={anchor < 0 ? undefined : `translations.l${anchor}`} disabled={readOnly || Boolean(disabled)}
      model={model} client={client} locale={singleLocale ?? referenceLocale} metadata={metadata} onFieldHistory={onFieldHistory} comments={comments} />
    if (singleLocale) {
      const index = workspace.locales.findIndex(item => item.locale === singleLocale)
      if (index < 0) return null
      return <LocalizedField key={path} field={field} path={path} name={`translations.l${index}.${path}`}
        workspace={workspace} variant={workspace.locales[index]!} conditions={conditions} hidden={false} filter="all" single onFieldHistory={onFieldHistory}
        model={model} client={client} metadata={metadata} readOnly={readOnly} disabled={disabled} renderValue={renderValue} flush={flush} onReview={onReview} comments={comments} onTranslateRequest={requestFieldTranslation} />
    }
    const headingId = `${headingPrefix}-${path}`
    return <Container key={path} role="group" aria-labelledby={headingId}
      className="my-5 min-w-0 [&:not(:has(>[data-translation-visible=true]))]:hidden">
      <div>
        <Heading id={headingId} level="h3">{field.label ?? humanize(field.name)}{!field.required && <FieldOptionalText className="ms-1" />}</Heading>
        {field.description && <Text size="small" className="mt-1 text-ui-fg-subtle">{field.description}</Text>}
      </div>
      {workspace.locales.map((variant, index) => <LocalizedField key={variant.locale} field={field} path={path} name={`translations.l${index}.${path}`}
        workspace={workspace} variant={variant} conditions={conditions} hidden={hiddenLocales.has(variant.locale)} filter={filter} onFieldHistory={onFieldHistory}
        model={model} client={client} metadata={metadata} readOnly={readOnly} disabled={disabled} renderValue={renderValue} flush={flush} onReview={onReview} comments={comments} onTranslateRequest={requestFieldTranslation} />)}
    </Container>
  }

  const prepareValue = async (field: DashboardField, value: unknown) => withTemporaryStructureIds(field, await prepareEditorialValue(field, value, { features, loadFeatures }))
  return <>
    <div className="flex justify-end py-1 empty:hidden"><TranslateDocumentControl workspace={workspace} model={model} client={client} metadata={metadata} singleLocale={singleLocale} readOnly={readOnly || Boolean(disabled)} prepareValue={prepareValue} fieldRequest={fieldRequest} /></div>
    <SchemaFieldTabs model={model} active={activeTab} onChange={onTabChange} errors={errors}
      renderField={field => render(field, field.name)} />
  </>
}

function WorkspaceFieldGroup({ field, path, readOnly, variantCount, comments, anchor, children }: {
  field: DashboardField
  path: string
  readOnly: boolean
  variantCount: number
  comments: FieldComments | undefined
  anchor: CommentAnchor | undefined
  children: ReactNode
}) {
  const { commentAnchorKey } = useModelContributions('comments')
  const { getFieldState } = useFormContext<FieldValues>()
  const toast = useDashboardToast()
  const editorial = useContext(EditorialFields)
  const insideFieldFocus = useContext(FieldFocusContext)
  const [focused, setFocused] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const label = field.label ?? humanize(field.name)
  const canMove = () => ![`shared.${path}`, ...Array.from({ length: variantCount }, (_, index) => `translations.l${index}.${path}`)]
    .some(name => hasUnparsedField({ field: getFieldState(name).error }))

  const surface = <div data-editorial-translation-group className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 border-t border-ui-border-base py-1.5 [&:not(:has([data-translation-visible=true]))]:hidden">
    <details open data-editorial-section className="group/group-field min-w-0" data-editorial-field={JSON.stringify([null, ...path.split('.')])}
      data-editorial-label={label} data-editorial-search={[path, field.description].filter(Boolean).join(' ')} tabIndex={-1}>
      <summary data-editorial-control className="flex min-h-7 cursor-pointer list-none items-center gap-2 txt-small-plus [&::-webkit-details-marker]:hidden">
        <Icon icon={icons.control.right} className="shrink-0 group-open/group-field:rotate-90" />
        <span className="min-w-0 wrap-anywhere">{label}{field.required ? <RequiredFieldText /> : <FieldOptionalText className="ms-2" />}</span>
      </summary>
      <div className="grid min-w-0 gap-1 border-s border-ui-border-base ps-3">
        {field.description && <Text size="xsmall" className="text-ui-fg-subtle">{field.description}</Text>}
        {children}
      </div>
    </details>
    <div className="flex min-h-7 items-center empty:hidden"><FieldActions label={label} description={field.description} triggerRef={trigger}
      onFocus={editorial && !insideFieldFocus && !focused ? () => requestAnimationFrame(() => {
        if (!trigger.current) return
        if (canMove()) setFocused(true)
        else toast.error(uiMessage('validation.invalidJson'))
      }) : undefined}
      unresolvedComments={comments && anchor ? comments.counts[commentAnchorKey(anchor)] : undefined}
      onComments={comments && anchor ? opener => comments.open({ anchor, label }, opener) : undefined} /></div>
  </div>
  return focused ? <FieldFocusModal label={label} readOnly={readOnly} canClose={canMove} onClose={() => setFocused(false)}
    restoreFocus={() => trigger.current?.focus({ preventScroll: true })}>{surface}</FieldFocusModal> : surface
}

type WorkspaceCondition = { readonly path: string; readonly description?: string | undefined; readonly condition: NonNullable<NonNullable<DashboardField['admin']>['condition']> }

function useUnavailableCondition(conditions: readonly WorkspaceCondition[], scope: string, fallback?: string): WorkspaceCondition | undefined {
  const { control } = useFormContext<FieldValues>()
  const paths = conditions.flatMap(({ path, condition }) => comparisons(condition).flatMap(leaf => {
    const reference = resolveConditionPath(path, leaf.field)
    return [scope ? scope + '.' + reference : reference, fallback ? fallback + '.' + reference : scope ? scope + '.' + reference : reference]
  }))
  const values = useWatch({ control, name: paths, disabled: conditions.length === 0 })
  const observed = new Map(paths.map((path, i) => [path, values[i]]))
  return conditions.find(({ path, condition }) => !evaluateCondition(condition, leaf => {
    const reference = resolveConditionPath(path, leaf.field)
    const value = observed.get(scope ? scope + '.' + reference : reference)
    return value === undefined && fallback ? observed.get(fallback + '.' + reference) : value
  }))
}

function SharedWorkspaceField({ field, path, conditions, contained, anchor, disabled, model, client, locale, metadata, onFieldHistory, comments }: {
  field: DashboardField; path: string; conditions: readonly WorkspaceCondition[]; contained: boolean; anchor?: string | undefined; disabled: boolean; model: DashboardModel;
  client: DashboardClient; locale?: string | undefined; metadata?: DashboardBootstrap['localeMetadata']; onFieldHistory?: ((path: string, localized: boolean, locale?: string, identity?: readonly string[]) => void) | undefined; comments?: FieldComments | undefined
}) {
  const { t } = useTranslation('dashboard')
  const name = `shared.${path}`
  const unavailable = useUnavailableCondition(conditions, 'shared', anchor)
  const { admin, ...controlField } = field
  const Surface = contained ? Container : 'div'
  if (unavailable) return <Text size="xsmall" className="py-2 text-ui-fg-subtle" data-translation-visible="true">
    {field.label ?? humanize(field.name)} · {unavailable.description ?? conditionExplanation(unavailable.condition, t)}
  </Text>
  return <Surface data-translation-visible="true" className={contained ? 'my-5 min-w-0' : undefined}>
    <FieldRenderer field={{ ...controlField, name, path: name, ...(admin?.currency ? { admin: { currency: admin.currency } } : {}) }} disabled={disabled}
      modelId={model.id} client={client} locale={locale} localeMetadata={metadata} historyPath={path} onFieldHistory={onFieldHistory}
      comments={comments} actionOptions={{
        label: field.label ?? humanize(field.name),
        onHistory: onFieldHistory && field.trackChanges !== false ? () => onFieldHistory(path, false, undefined, field.path.split('.')) : undefined,
      }} />
  </Surface>
}

function LocalizedField({ field, path, name, workspace, variant, conditions, hidden, filter, single, onFieldHistory, model, client, metadata, readOnly, disabled, renderValue, flush, onReview, comments, onTranslateRequest }: {
  field: DashboardField; path: string; name: string; workspace: LocalizationWorkspace; variant: LocalizationVariant; conditions: readonly WorkspaceCondition[];
  hidden: boolean; filter: WorkspaceFilter; single?: boolean; onFieldHistory?: ((path: string, localized: boolean, locale?: string, identity?: readonly string[]) => void) | undefined; model: DashboardModel; client: DashboardClient; metadata?: DashboardBootstrap['localeMetadata'];
  readOnly: boolean; disabled?: boolean | undefined; renderValue?: ((field: DashboardField, value: unknown, locale?: string) => ReactNode) | undefined; flush?: (() => Promise<DashboardDocument>) | undefined; onReview?: (() => void) | undefined; comments?: FieldComments | undefined; onTranslateRequest?: ((field: string, sourceLocale: string, targetLocale: string) => void) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const form = useFormContext<FieldValues>()
  const value = useWatch({ control: form.control, name })
  const prompt = useDashboardPrompt()
  const toast = useDashboardToast()
  const features = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const copyInFlight = useRef(false)
  const copyMounted = useRef(true)
  const copyDisabled = useRef(readOnly || Boolean(disabled))
  copyDisabled.current = readOnly || Boolean(disabled)
  useEffect(() => { copyMounted.current = true; return () => { copyMounted.current = false } }, [])
  const [review, setReview] = useState(false)
  const [focused, setFocused] = useState(false)
  const reviewState = variant.reviews?.[path]
  const hasValue = meaningfulValue(field, value)
  const storedValue = valueAt(variant.values, path)
  const explicit = storedValue !== undefined
  const incomplete = variant.issues.some(issue => issue.field === path || issue.field.startsWith(`${path}.`))
  const unavailable = useUnavailableCondition(conditions, name.split('.').slice(0, 2).join('.'), 'shared')
  const active = !unavailable
  const { admin, description: _description, ...controlField } = field
  const visible = filter === 'all' || (filter === 'missing' && !meaningfulValue(field, storedValue)) || (filter === 'incomplete' && incomplete) || reviewState?.status === filter
  const reviewTrigger = useRef<HTMLButtonElement>(null)
  const language = localeName(variant.locale, metadata)
  const label = field.label ?? humanize(field.name)
  const copyFromLocale = async (sourceLocale: string) => {
    if (copyInFlight.current || copyDisabled.current) return
    const sourceIndex = workspace.locales.findIndex(item => item.locale === sourceLocale)
    if (sourceIndex < 0 || sourceLocale === variant.locale) return
    const sourceName = `translations.l${sourceIndex}.${path}`
    const source = form.getValues(sourceName)
    const storedSource = valueAt(workspace.locales[sourceIndex]!.values, path)
    if (source === undefined || storedSource === undefined && !form.getFieldState(sourceName as Path<FieldValues>).isDirty) {
      toast.info(uiMessage('localization.copySourceMissing'))
      return
    }
    if (hasUnparsedField({ field: form.getFieldState(sourceName as Path<FieldValues>).error })) {
      toast.error(uiMessage('validation.invalidJson'))
      return
    }
    const sourceSnapshot = structuredClone(source)
    const targetSnapshot = structuredClone(form.getValues(name))
    if (targetSnapshot !== undefined && !await prompt(t => ({
      title: t('localization.copyOverwriteTitle', { field: label }),
      description: t('localization.copyOverwriteDescription', { source: localeName(sourceLocale, metadata), target: language }),
      confirmText: t('localization.copyValue'), confirmIcon: icons.action.copy, cancelText: t('common.actions.cancel'),
    }))) return
    if (!copyMounted.current || copyDisabled.current || stable(form.getValues(sourceName)) !== stable(sourceSnapshot) || stable(form.getValues(name)) !== stable(targetSnapshot)) {
      toast.info(uiMessage('localization.copyTargetChanged'))
      return
    }
    copyInFlight.current = true
    try {
      const prepared = await prepareEditorialValue(field, sourceSnapshot, { features, loadFeatures })
      if (!copyMounted.current || copyDisabled.current || stable(form.getValues(sourceName)) !== stable(sourceSnapshot) || stable(form.getValues(name)) !== stable(targetSnapshot)) {
        toast.info(uiMessage('localization.copyTargetChanged'))
        return
      }
      form.setValue(name, withTemporaryStructureIds(field, prepared), { shouldDirty: true, shouldValidate: true })
      toast.success(uiMessage('localization.valueCopied', { source: localeName(sourceLocale, metadata), target: language }))
    } catch (error) {
      toast.error(error instanceof EditorialClipboardError ? uiMessage(`editor.document.clipboard.${error.reason}`) : uiMessage('localization.copyFailed'))
    } finally { copyInFlight.current = false }
  }
  const configuration = useBootstrap().data
  const translationAvailable = configuration?.translationAvailable === true
  const glossarySource = workspace.sourceLocale ?? configuration?.defaultLocale ?? workspace.locales.find(item => item.started)?.locale
  const translateFromLocale = async (sourceLocale: string) => {
    if (copyDisabled.current || !translationAvailable || !onTranslateRequest) return
    const sourceIndex = workspace.locales.findIndex(item => item.locale === sourceLocale)
    if (sourceIndex < 0 || sourceLocale === variant.locale) return
    const sourceName = `translations.l${sourceIndex}.${path}`
    // The provider sees saved content, so unsaved edits to either side must be saved first.
    if (form.getFieldState(sourceName as Path<FieldValues>).isDirty || form.getFieldState(name as Path<FieldValues>).isDirty) {
      toast.info(uiMessage('localization.translateSaveFirst'))
      return
    }
    onTranslateRequest(field.name, sourceLocale, variant.locale)
  }
  const translateFromLocales = translationAvailable && !readOnly && !disabled && field.localized && !path.includes('.') && variant.values !== null
    ? workspace.locales.flatMap(source => source.locale !== variant.locale && source.values !== null && valueAt(source.values, path) !== undefined
      ? [{ locale: source.locale, label: localeName(source.locale, metadata), flag: metadata?.[source.locale]?.flag, onSelect: () => { void translateFromLocale(source.locale) } }] : [])
    : undefined
  const copyFromLocales = !readOnly && !disabled && field.localized
    ? workspace.locales.flatMap((source, sourceIndex) => {
      if (source.locale === variant.locale) return []
      const sourceName = `translations.l${sourceIndex}.${path}`
      const available = form.getValues(sourceName) !== undefined &&
        (valueAt(source.values, path) !== undefined || form.getFieldState(sourceName as Path<FieldValues>).isDirty) &&
        !hasUnparsedField({ field: form.getFieldState(sourceName as Path<FieldValues>).error })
      return available ? [{ locale: source.locale, label: localeName(source.locale, metadata), flag: metadata?.[source.locale]?.flag, onSelect: () => { void copyFromLocale(source.locale) } }] : []
    })
    : undefined

  if (unavailable && !hidden && filter === 'all') return <Text size="xsmall" className="py-2 text-ui-fg-subtle" data-translation-visible="true">
    {single ? label : language} · {unavailable.description ?? conditionExplanation(unavailable.condition, t)}
  </Text>
  return <div lang={variant.locale} dir={metadata?.[variant.locale]?.direction} className="min-w-0" hidden={hidden || !active || (!visible && !focused)} data-translation-visible={!hidden && active && (visible || focused)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocused(false)
    }}>
    {readOnly && variant.values === null && <div className="flex flex-wrap items-center gap-2 py-2">
      {!single && <Text size="small"><LocaleLabel locale={variant.locale} metadata={metadata} /></Text>}
      <Badge>{t('editor.document.notPublished')}</Badge>
      {reviewState && <Badge>{t(reviewLabels[reviewState.status])}</Badge>}
    </div>}
    {(!readOnly || variant.values !== null) && <FieldRenderer field={{ ...controlField, name, path: name, label: single ? label : language,
      ...(admin?.currency ? { admin: { currency: admin.currency } } : {}), ...(single && field.description ? { description: field.description } : {}) }}
      modelId={model.id} client={client} locale={variant.locale} localeMetadata={metadata} disabled={readOnly || Boolean(disabled)} showOptional={Boolean(single)} historyPath={path} comments={comments} commentLabel={label}
      headerStatus={<>
        {!explicit && !hasValue ? <Badge>{field.defaultValue === undefined ? t('common.status.missing') : t('editor.fields.defaultAvailable')}</Badge>
          : !explicit && <Text as="span" size="xsmall" className="text-ui-fg-subtle">{t('editor.document.unsavedShort')}</Text>}
        {reviewState && <Badge>{t(reviewLabels[reviewState.status])}</Badge>}
      </>} actionOptions={{
        label: `${label} — ${language}`, description: field.description, triggerRef: reviewTrigger,
        onHistory: onFieldHistory && field.trackChanges !== false ? () => onFieldHistory(path, field.localized, variant.locale, field.path.split('.')) : undefined,
        onReview: !readOnly && !disabled && reviewState?.baseline ? () => setReview(true) : undefined,
        copyFromLocales,
        translateFromLocales,
      }} onFieldHistory={onFieldHistory ? (fieldPath, localized, _locale, identity) => onFieldHistory(fieldPath, localized, variant.locale, identity) : undefined} />}
    {model.id !== 'translationGlossary' && glossarySource && glossarySource !== variant.locale &&
      ['text', 'textarea', 'richText'].includes(field.type) && configuration?.models.some(item => item.id === 'translationGlossary') &&
      <GlossaryHints documentId={workspace.id} version={workspace.version} model={model.id} field={path} sourceLocale={glossarySource} locale={variant.locale}
        source={valueAt(workspace.locales.find(item => item.locale === glossarySource)?.values, path)} target={value}
        apply={readOnly || disabled || field.type === 'richText' ? undefined : term => {
          if (!copyDisabled.current && !form.getValues(name)) form.setValue(name, term, { shouldDirty: true, shouldValidate: true })
        }} />}
    {review && reviewState && <TranslationReview field={field} path={path} variant={variant} workspace={workspace} state={reviewState} renderValue={renderValue}
      model={model} client={client} metadata={metadata} flush={flush} onClose={() => setReview(false)} onRestoreFocus={event => {
        if (reviewTrigger.current?.isConnected) { event.preventDefault(); reviewTrigger.current.focus() }
      }} onReview={onReview} />}
  </div>
}

const reviewLabels: Record<TranslationReviewState['status'], string> = {
  'not-reviewed': 'editor.document.translationNotReviewed', 'up-to-date': 'editor.document.translationUpToDate',
  'review-needed': 'editor.document.translationReviewNeeded', 'source-unavailable': 'editor.document.translationSourceUnavailable',
}

function TranslationReview({ field, path, variant, workspace, state, model, client, metadata, renderValue, flush, onClose, onRestoreFocus, onReview }: {
  field: DashboardField; path: string; variant: LocalizationVariant; workspace: LocalizationWorkspace; state: TranslationReviewState;
  model: DashboardModel; client: DashboardClient; metadata?: DashboardBootstrap['localeMetadata']; renderValue?: ((field: DashboardField, value: unknown, locale?: string) => ReactNode) | undefined; flush?: (() => Promise<DashboardDocument>) | undefined;
  onClose(): void; onRestoreFocus(event: Event): void; onReview?: (() => void) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const baseline = useRef({ token: state.baseline, version: workspace.version, revision: state.previousRevision,
    sourceLocale: workspace.sourceLocale, source: valueAt(workspace.locales.find(item => item.locale === workspace.sourceLocale)?.values, path),
    target: valueAt(variant.values, path) }).current
  const [previous, setPrevious] = useState<unknown>()
  const [previousError, setPreviousError] = useState(false)
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  useEffect(() => {
    if (!baseline.revision) return
    const controller = new AbortController()
    void client.getRevision(model.id, workspace.id, baseline.revision, controller.signal).then(result => {
      if (!controller.signal.aborted) setPrevious(valueAt(result.snapshot, path))
    }).catch(() => { if (!controller.signal.aborted) setPreviousError(true) })
    return () => controller.abort()
  }, [baseline.revision, client, model.id, path, workspace.id])
  const submit = async (): Promise<void> => {
    if (saving.current || !flush || !baseline.token || baseline.version === undefined) return
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const current = await flush()
      if (current.version !== baseline.version) throw new DashboardMessageError('editor.document.translationReviewSourceChanged')
      await client.reviewTranslation(model.id, workspace.id, { locale: variant.locale, field: path, baseline: baseline.token, expectedVersion: baseline.version })
      onReview?.()
      onClose()
    } catch (error) { setError(error) }
    finally { saving.current = false; setBusy(false) }
  }
  return <FocusModal open onOpenChange={open => { if (!open && !saving.current) onClose() }}>
    <FocusModal.Content onCloseAutoFocus={onRestoreFocus}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('editor.document.reviewTranslation')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0">
        <div className="mx-auto grid w-full max-w-4xl gap-4 p-6">
          <Heading level="h2">{field.label ?? humanize(field.name)}</Heading>
          <FocusModal.Description>{t('editor.document.reviewTranslationDescription')}</FocusModal.Description>
          {previousError && <Text size="small" className="text-ui-fg-subtle">{t('editor.document.previousSourceUnavailable')}</Text>}
          {[
            ...(baseline.revision ? [{ key: 'previous', label: t('editor.document.previousReviewedSource'), data: previous, locale: variant.locale }] : []),
            { key: 'source', label: t('editor.document.currentReviewSource', { locale: localeName(baseline.sourceLocale ?? '', metadata) }), data: baseline.source, locale: baseline.sourceLocale },
            { key: 'translation', label: t('editor.document.currentReviewTranslation', { locale: localeName(variant.locale, metadata) }), data: baseline.target, locale: variant.locale },
          ].map(item => <Container key={item.key}>
            <Heading level="h3">{item.label}</Heading>
            <div lang={field.localized ? item.locale : undefined} dir={field.localized ? metadata?.[item.locale ?? '']?.direction : undefined} className="mt-2 min-w-0 wrap-anywhere">
              {item.data == null ? t('integrity.unavailable') : renderValue ? renderValue(field, item.data, item.locale) : String(item.data)}
            </div>
          </Container>)}
          {error !== undefined && <Text size="small" role="alert" className="text-ui-fg-error">{messageText(t, error)}</Text>}
        </div>
      </FocusModal.Body>
      {flush && <FocusModal.Footer>
        <Button type="button" loading={busy} disabled={busy} onClick={() => void submit()}><Icon icon={icons.control.selected} />{t('editor.document.markTranslationReviewed')}</Button>
      </FocusModal.Footer>}
    </FocusModal.Content>
  </FocusModal>
}

function valueAt(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => Array.isArray(current) ? current[Number(key)] : isRecord(current) ? current[key] : undefined, value)
}

function dataAt(value: unknown, path: string): EditorData {
  const part = valueAt(value, path)
  return isRecord(part) ? part : {}
}

function writeAt(root: EditorData, path: string, value: EditorData): void {
  const keys = path.split('.')
  const leaf = keys.pop()!
  const parent = keys.reduce<EditorData>((current, key) => {
    const next = current[key]
    if (isRecord(next)) return next
    const child: EditorData = {}
    current[key] = child
    return child
  }, root)
  parent[leaf] = value
}

function scopePatch(fields: readonly DashboardField[], before: EditorData, after: EditorData, localized?: boolean): EditorData {
  const patch: EditorData = {}
  for (const field of fields) {
    if (field.type === 'computed' || field.type === 'generated') continue
    const previous = before[field.name]
    const next = after[field.name]
    if (field.type === 'group') {
      const children = scopePatch(field.fields ?? [], isRecord(previous) ? previous : {}, isRecord(next) ? next : {}, localized)
      if (Object.keys(children).length) patch[field.name] = children
    } else if ((localized === undefined || field.localized === localized) && stable(previous) !== stable(next)) {
      if (previous == null && (next == null || next === '' || Array.isArray(next) && next.length === 0 || field.type === 'richText' && !meaningfulValue(field, next))) continue
      patch[field.name] = next == null || next === '' && (field.type === 'select' || field.type === 'date' || field.required || (field.minLength ?? 0) > 0) ? null : next
    }
  }
  return patch
}

function localizedDocumentValues(fields: readonly DashboardField[], shared: EditorData, localized: EditorData): EditorData {
  const result: EditorData = {}
  for (const field of fields) {
    if (field.type === 'computed' || field.type === 'generated') continue
    if (field.type === 'group') {
      const value = localizedDocumentValues(field.fields ?? [],
        isRecord(shared[field.name]) ? shared[field.name] as EditorData : {},
        isRecord(localized[field.name]) ? localized[field.name] as EditorData : {})
      if (Object.keys(value).length) result[field.name] = value
      continue
    }
    const source = field.localized ? localized : shared
    if (Object.hasOwn(source, field.name)) result[field.name] = structuredClone(source[field.name])
  }
  return result
}

function meaningfulValue(field: DashboardField, value: unknown): boolean {
  if (value == null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number' || typeof value === 'boolean') return true
  if (field.type === 'richText') return hasRichTextContent(value)
  if (Array.isArray(value)) {
    if (field.type !== 'array' && field.type !== 'blocks') return value.length > 0
    return value.some(item => {
      if (!isRecord(item)) return false
      const children = field.type === 'blocks' ? field.blocks?.find(block => block.id === item.type)?.fields : field.fields
      return scopeHasContent(children ?? [], item)
    })
  }
  if (!isRecord(value)) return false
  if (field.type === 'group') return scopeHasContent(field.fields ?? [], value)
  return Object.keys(value).length > 0
}

function hasRichTextContent(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (typeof value.text === 'string' && value.text.trim().length) return true
  if (typeof value.type === 'string' && !['doc', 'paragraph', 'text'].includes(value.type)) return true
  if (Array.isArray(value.content)) return value.content.some(hasRichTextContent)
  return isRecord(value.attrs) && Object.keys(value.attrs).some(key => key !== 'id' && value.attrs && (value.attrs as EditorData)[key] != null)
}

function scopeHasContent(fields: readonly DashboardField[], values: EditorData): boolean {
  return fields.some(field => meaningfulValue(field, values[field.name]))
}

function cloneFieldDefault(field: DashboardField, input: unknown): unknown {
  const value = structuredClone(input)
  if (field.type !== 'array' && field.type !== 'blocks') return value
  const data = { [field.name]: value }
  visitStructureRows([{ ...field, path: field.name }], data, row => { row.id = `new:${crypto.randomUUID()}` })
  return value
}

function supportsDefaultReset(type: DashboardField['type']): boolean {
  return ['text', 'textarea', 'email', 'telephone', 'url', 'slug', 'color', 'icon', 'code', 'markdown', 'number', 'integer', 'percentage', 'slider', 'rating', 'date', 'datetime', 'checkbox', 'select', 'radioGroup', 'segmentedControl', 'buttonGroup', 'cardSelect', 'alignment', 'multiSelect', 'checkboxGroup'].includes(type)
}

export function CreateDocumentForm(props: {
  readonly model: DashboardModel
  readonly client: DashboardClient
  readonly locale?: string | undefined
  readonly parentId?: string | null | undefined
  readonly localeMetadata?: DashboardBootstrap['localeMetadata']
  readonly singleton?: boolean | undefined
  readonly duplicate?: boolean
  readonly initialValues?: Readonly<Record<string, unknown>> | undefined
  readonly modal?: { title: string; dismiss(): void; restoreFocus(event: Event): void; contextual?: boolean; confirmUnsaved?: boolean; discardDescription?: string | undefined }
  onCreated(document: DashboardDocument): void | Promise<void>
}) {
  const { t } = useTranslation('dashboard')
  const ruleTrace = useMemo(() => import.meta.env?.DEV ? ruleObservations() : undefined, [props.model.id, props.locale])
  const registerRuleTrace = EditorRuleInspector ? use(EditorRuleInspector) : null
  useEffect(() => ruleTrace && registerRuleTrace ? registerRuleTrace(ruleTrace) : undefined, [registerRuleTrace, ruleTrace])
  const formId = useId()
  const formElement = useRef<HTMLFormElement>(null)
  const form = useForm<FieldValues>({ defaultValues: { ...initialModelValues(props.model), ...props.initialValues }, mode: 'onSubmit' })
  const { isDirty, errors } = form.formState
  const prompt = useDashboardPrompt()
  const inFlight = useRef(false)
  const confirmingLeave = useRef(false)
  const committed = useRef(false)
  const invalidField = useRef<string>(undefined)
  const [saving, setSaving] = useState(false)
  const [activeTab, setActiveTab] = useState(props.model.admin?.tabs?.[0]?.id ?? '__general')
  const [created, setCreated] = useState<DashboardDocument | null>()
  const [file, setFile] = useState<File | null>(null)
  const [pendingUpload, setPendingUpload] = useState<{ key: string; transfer: UploadTransfer }>()
  const [error, setError] = useState<unknown>()
  const [fieldFailures, setFieldFailures] = useState<ReadonlyMap<string, FieldIssue | DashboardRequestError>>(() => new Map())
  const setFocus = form.setFocus
  useEffect(() => {
    if (saving || !invalidField.current) return
    const path = invalidField.current
    invalidField.current = undefined
    const rootName = path.split(/[.[{]/, 1)[0]
    const tab = editorTabs(props.model, t).find(item => item.fields.some(field => field.name === rootName))
    if (tab) setActiveTab(tab.id)
    const frame = requestAnimationFrame(() => revealInvalidField(path, setFocus, 'nearest', formElement.current))
    return () => cancelAnimationFrame(frame)
  }, [saving, setFocus, props.model, t])
  const upload = props.model.upload
  const [choice, setChoice] = useState('')
  const destinations = upload?.destinations
  const destination = destinations?.length === 1 ? destinations[0] : destinations?.includes(choice) ? choice : upload?.defaultDestination
  const needsDestination = destinations !== undefined && !destination
  const description = upload
    ? t('editor.document.creatingThenUpload')
    : props.model.publishing ? t('editor.document.creatingDraft') : t('editor.document.creationValidation')
  const submitLabel = props.modal?.contextual ? (props.model.publishing ? t('editor.document.createDraftAndSelect') : t('editor.relationships.createAndSelect')) : upload ? t('editor.creation.uploadTitle') : props.model.publishing ? t('editor.document.createDraft') : t('editor.creation.title')

  const openCreated = async (document: DashboardDocument): Promise<void> => {
    try {
      await props.onCreated(document)
    } catch {
      setError(uiMessage('editor.document.createdOpenFailed'))
    }
  }

  const submit = form.handleSubmit(async values => {
    const actions = dashboardActions(props.model)
    if (!actions.create || props.duplicate && !actions.duplicate || inFlight.current || committed.current || (upload && (!file || needsDestination))) return
    const title = props.model.fields.find(field => field.name === props.model.titleField && field.required && field.type === 'text')
    if (!upload && title && (typeof values[title.name] !== 'string' || !values[title.name].trim())) {
      form.setError(title.name, { type: 'required' }, { shouldFocus: true })
      return
    }
    inFlight.current = true
    setSaving(true)
    setError(undefined)
    let document: DashboardDocument | null
    try {
      const data = persistedStructureData(props.model.fields, values)
      for (const field of props.model.fields) if (field.type === 'identifier' && data[field.name] === '') delete data[field.name]
      const input = { ...(props.duplicate && { duplicate: true as const }), ...(props.locale ? { locale: props.locale } : {}), ...(props.model.hierarchy ? { parentId: props.parentId ?? null } : {}), data }
      let result: DashboardDocumentResult
      if (upload && file) {
        if (!props.client.uploadTransportConfigured) {
          result = await props.client.uploadAsset(props.model.id, file, undefined, undefined, destination ? { destination } : {})
        } else {
          const fingerprint = await uploadSourceFingerprint(file)
          const key = uploadRecoveryKey(props.client.recoveryEndpoint + '/' + props.model.id, destination, fingerprint)
          const persisted = loadUploadTransfer(key)
          const candidate = persisted ?? (pendingUpload?.key === key ? pendingUpload.transfer : undefined)
          const transfer = candidate?.sourceFingerprint === fingerprint ? candidate : undefined
          result = await props.client.uploadAsset(props.model.id, file, undefined, undefined, {
            ...(destination ? { destination } : {}), ...(transfer ? { transfer } : {}), sourceFingerprint: fingerprint,
            onTransfer: current => {
              if (!current.multipart) return
              const identified = { ...current, sourceFingerprint: fingerprint }
              setPendingUpload({ key, transfer: identified })
              saveUploadTransfer(key, identified)
            },
          })
          clearUploadTransfer(key)
          setPendingUpload(undefined)
        }
      } else {
        result = props.singleton ? await props.client.createSingleton(props.model.id, input) : await props.client.createDocument(props.model.id, input)
      }
      document = result.document
      committed.current = true
      setCreated(document)
    } catch (cause) {
      const issues = cause instanceof DashboardRequestError ? cause.validationIssues : []
      const paths = issues.map(issue => ({ issue, path: validationIssueFieldPath(issue.path, props.model.id) })).filter((item): item is { issue: ValidationIssue; path: string } => Boolean(item.path))
      if (paths.length) for (const { issue, path } of paths) {
        invalidField.current ??= path
        if (cause instanceof DashboardRequestError) setFieldFailures(previous => new Map(previous).set(path, validationIssueError(cause, issue)))
        form.setError(path as Path<FieldValues>, { type: 'server' })
      }
      else {
        const path = validationPath(cause, props.model.id)
        if (path) {
          invalidField.current = path
          if (cause instanceof DashboardRequestError) setFieldFailures(previous => new Map(previous).set(path, cause))
          form.setError(path as Path<FieldValues>, { type: 'server' })
        } else setError(cause instanceof DashboardRequestError ? cause : uiMessage('editor.document.createFailed'))
      }
      return
    } finally {
      inFlight.current = false
      setSaving(false)
    }
    if (document) await openCreated(document)
    else setError(uiMessage('editor.document.createdLoadFailed'))
  })

  const hasUnsavedValues = () => !committed.current && (Boolean(props.initialValues && Object.keys(props.initialValues).length) || isDirty || file !== null || hasUnparsedField(errors))
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      if (queryPlaygroundOnly(current, next)) return false
      if (inFlight.current || confirmingLeave.current) return true
      if (!hasUnsavedValues()) return false
      confirmingLeave.current = true
      try {
        return !(await prompt(t => ({ title: t('editor.document.leaveCreationTitle'), description: t('editor.document.leaveCreationDescription'), confirmText: t('editor.document.discardValues'), confirmIcon: icons.action.discard, cancelText: t('editor.document.keepEditing'), variant: 'danger' })))
      } finally {
        confirmingLeave.current = false
      }
    },
    enableBeforeUnload: () => inFlight.current || hasUnsavedValues(),
  })

  const action = created ? <Button type="button" onClick={() => void openCreated(created)}><Icon icon={icons.action.openExternal} />{t('editor.document.openCreated')}</Button> :
    <Button type="submit" form={formId} loading={saving} disabled={saving || created === null || Boolean(upload && (!file || needsDestination))}><Icon icon={icons.action.create} />{submitLabel}</Button>
  const creationContext = { model: props.model.id, locale: props.locale, stage: 'draft' as const, canWrite: !saving && created === undefined, view: 'create' }
  const formContent = <form ref={formElement} id={formId} className={props.modal ? 'mx-auto grid w-full max-w-3xl gap-4 px-4 py-6 sm:px-8 sm:py-10' : 'mx-auto w-full max-w-[920px] pb-16'} onSubmit={event => void submit(event)}>
    <InjectionZone name="document.main.before" context={creationContext} />
    {!props.modal && <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base py-4">
      <div>
        <Heading level="h1">{props.singleton && !props.model.labels?.singular ? t('editor.creation.singletonTitle') : creationTitle(props.model, t)}</Heading>
        <Text size="small" className="text-ui-fg-subtle">{description}</Text>
      </div>
      {action}
    </div>}
    {props.modal && <FocusModal.Description asChild><Text size="small" className="text-ui-fg-subtle">{description}</Text></FocusModal.Description>}
    {error !== undefined && <div className="rounded-md border border-ui-fg-error px-3 py-2 text-sm text-ui-fg-error" role="alert">{messageText(t, error)}</div>}
    {upload ? <div className="grid gap-2 rounded-md border border-dashed border-ui-border-base p-4"
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={event => {
        event.preventDefault()
        if (!inFlight.current && !committed.current && event.dataTransfer.files[0]) setFile(event.dataTransfer.files[0])
      }}>
      {destinations && destinations.length > 1 && <Select value={destination ?? ''} onValueChange={setChoice} disabled={saving || created !== undefined}>
        <Select.Trigger aria-label={t('media.destination')}><Select.Value placeholder={t('media.destination')} /></Select.Trigger>
        <Select.Content>{destinations.map(name => <Select.Item key={name} value={name}>{name}</Select.Item>)}</Select.Content>
      </Select>}
      {destinations?.length === 0 && <Text size="small">{t('media.unavailableValue')}</Text>}
      <Label htmlFor={`${formId}-file`}>{t('editor.document.uploadFile')}</Label>
      <Input id={`${formId}-file`} type="file" accept={upload.mimeTypes.join(',')} disabled={destinations?.length === 0 || saving || created !== undefined}
        onChange={event => setFile(event.currentTarget.files?.[0] ?? null)} />
      {file && <Text size="small" className="wrap-anywhere">{file.name}</Text>}
    </div> : <SchemaFieldTabs model={props.model} active={activeTab} onChange={setActiveTab} errors={errors}
      renderField={field => <FieldRenderer key={field.path} field={field} disabled={saving || created !== undefined}
        modelId={props.model.id} client={props.client} locale={props.locale} localeMetadata={props.localeMetadata} />} />}
    <InjectionZone name="document.main.after" context={creationContext} />
    <InjectionZone name="editor.footer" context={creationContext} />
  </form>

  const modal = props.modal
  const dismissModal = async () => {
    if (!modal || inFlight.current || confirmingLeave.current) return
    if ((!modal.contextual && !modal.confirmUnsaved) || !hasUnsavedValues()) { modal.dismiss(); return }
    confirmingLeave.current = true
    try {
      if (await prompt(t => ({ title: t('editor.document.discardValuesTitle'), description: modal.discardDescription ?? t('editor.document.noRelatedCreate'), confirmText: t('editor.document.discardValues'), confirmIcon: icons.action.discard, cancelText: t('editor.document.keepEditing'), variant: 'danger' }))) modal.dismiss()
    } finally { confirmingLeave.current = false }
  }
  return <EditorRuleTrace.Provider value={ruleTrace}><FormProvider {...form}><FormScope.Provider value={{ model: props.model, dirty: hasUnsavedValues(), readOnly: created !== undefined, locked: saving, submit: async () => { if (!saving && created === undefined && (!upload || file)) await submit() } }}><FieldFailures.Provider value={fieldFailures}>
    {modal ? <FocusModal open onOpenChange={open => { if (!open) void dismissModal() }}>
      <FocusModal.Content onCloseAutoFocus={modal.restoreFocus}>
        <FocusModal.Header>
          <FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{modal.title}</Heading></FocusModal.Title>
        </FocusModal.Header>
        <FocusModal.Body className="min-h-0">{formContent}</FocusModal.Body>
        <FocusModal.Footer>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => void dismissModal()}>{t('common.actions.cancel')}</Button>
          {action}
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal> : formContent}
  </FieldFailures.Provider></FormScope.Provider></FormProvider></EditorRuleTrace.Provider>
}

// JSON fields retain invalid text locally until it can be parsed into form data.
function hasUnparsedField(errors: object): boolean {
  return Object.entries(errors).some(([key, value]) => key !== 'ref' && value && typeof value === 'object' &&
    (value.type === 'parse' || typeof value.type !== 'string' && hasUnparsedField(value)))
}

type FieldCommentAnchor = Exclude<CommentAnchor, { scope: 'document' }>
type DiscussionMappingSnapshot = Map<string, {
  readonly anchor: FieldCommentAnchor
  readonly mappings: readonly MappedDiscussionSelection[]
  readonly value: unknown
}>

function discussionMappingPatch(snapshot: DiscussionMappingSnapshot | undefined, patch: EditorData,
  revisionValue: (value: unknown, path: readonly string[]) => unknown, locale?: string) {
  const keys: string[] = []
  const mappings: (MappedDiscussionSelection & { readonly key: string })[] = []
  for (const [key, { anchor, mappings: fieldMappings, value }] of snapshot ?? []) {
    if ((anchor.scope === 'localized' ? anchor.locale : undefined) !== locale ||
      !Object.hasOwn(patch, anchor.path[0]!)) continue
    const path = anchor.path.map(segment => segment.startsWith('@blk_') ? segment.split(':')[0]! : segment)
    if (!equalContent(value, revisionValue(patch, path))) continue
    keys.push(key)
    mappings.push(...fieldMappings.map(mapping => ({ key, ...mapping })))
  }
  return keys.length ? { selectionMappingKeys: keys, selectionMappings: mappings } : {}
}
type FieldComments = { counts: Readonly<Record<string, number>>; workspace: boolean; selections: readonly CommentHighlight[]; open(target: CommentTarget, opener: HTMLElement | null): void; mapSelections?(anchor: FieldCommentAnchor, mappings: readonly MappedDiscussionSelection[], value: unknown): void }
const FieldFocusContext = createContext(false)

export function FieldFocusModal({ label, readOnly, wide = false, canClose, onClose, restoreFocus, children }: {
  label: string
  readOnly: boolean
  wide?: boolean
  canClose(): boolean
  onClose(): void
  restoreFocus(): void
  children: ReactNode
}) {
  const { t } = useTranslation('dashboard')
  return <FocusModal open onOpenChange={open => { if (!open && canClose()) onClose() }}>
    <FocusModal.Content onCloseAutoFocus={event => {
      event.preventDefault()
      requestAnimationFrame(restoreFocus)
    }}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{label}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0">
        <FocusModal.Description className="sr-only">{t(readOnly ? 'errors.readOnly' : 'editor.fields.focusDescription')}</FocusModal.Description>
        <div className={wide ? 'mx-auto w-full max-w-[1600px] p-6' : 'mx-auto w-full max-w-3xl p-6 [&_textarea]:min-h-64'}>
          <FieldFocusContext.Provider value={true}>{children}</FieldFocusContext.Provider>
        </div>
      </FocusModal.Body>
      <FocusModal.Footer><FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.done')}</Button></FocusModal.Close></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}

type FieldRendererProps = {
  field: DashboardField
  disabled: boolean
  modelId: string
  client: DashboardClient
  locale?: string | undefined
  localeMetadata?: DashboardBootstrap['localeMetadata']
  onFieldHistory?: ((path: string, localized: boolean, locale?: string, identity?: readonly string[]) => void) | undefined
  historyPath?: string | undefined
  showOptional?: boolean | undefined
  headerStatus?: ReactNode
  actionOptions?: ComponentProps<typeof FieldActions> | undefined
  comments?: FieldComments | undefined
  commentLabel?: string | undefined
  copyFieldLink?: (() => void) | undefined
}

export function FieldRenderer(input: FieldRendererProps) {
  const props = input.field.readOnly ? { ...input, disabled: true } : input
  const editorial = useContext(EditorialFields)
  if (!editorial) return <FieldAvailability {...props} />
  return <EditorialField {...props} editorial={editorial} />
}

function FieldAvailability(props: FieldRendererProps) {
  const activeTab = useContext(ActiveEditorTab)
  if (!activeTab && props.field.type === 'richText') return null
  const condition = props.field.admin?.condition
  if (condition || props.field.requiredWhen || typeof props.field.admin?.readOnly === 'object') return <ConditionalField {...props} />
  return <FieldWithInjections {...props} />
}

function FieldWithInjections(props: FieldRendererProps) {
  const context = { model: props.modelId, field: props.field.path, locale: props.locale, canWrite: !props.disabled, view: 'document' }
  return <FieldState.Provider value={{ field: props.field, disabled: !!props.disabled }}><InjectionZone name="field.before" context={context} />
    <ExtensionScope field={props.field.path} schemaField={props.historyPath ?? props.field.path} model={props.modelId} locale={props.locale} canWrite={!props.disabled && props.field.admin?.readOnly !== true}>
      <ExtensionPoint name="field.control"><FieldContent name={props.field.name}><FieldControl {...props} /></FieldContent></ExtensionPoint>
      <ExtensionPoint name="field.actions" />
    </ExtensionScope>
    <InjectionZone name="field.after" context={context} /></FieldState.Provider>
}

function editorialPath(name: string, workspace: boolean, getValues: (path: string) => unknown) {
  const segments = name.split('.')
  const start = workspace ? segments[0] === 'translations' ? 2 : 1 : 0
  return segments.slice(start).map((part, index) => {
    if (!/^\d+$/.test(part)) return part
    const row = getValues(segments.slice(0, start + index + 1).join('.'))
    return isRecord(row) && typeof row.id === 'string' ? `@${row.id}` : null
  })
}

export function editorialItemIdentity(localized: boolean, locale: string | undefined, path: readonly (string | null)[], child?: string): string | undefined {
  if (path.includes(null)) return undefined
  return JSON.stringify([localized ? locale ?? null : null, ...path, ...(child ? [child] : [])])
}

function EditorialField(props: FieldRendererProps & { editorial: NonNullable<ContextType<typeof EditorialFields>> }) {
  const { diffContent } = useModelContributions('content')
  const dashboardToast = useDashboardToast()
  const activeTab = useContext(ActiveEditorTab)
  const { field, editorial } = props
  const { control, getValues } = useFormContext<FieldValues>()
  const name = field.name as Path<FieldValues>
  const media = useOptionalModelContributions('media')
  const watchValue = field.type === 'assetUsage' || ['empty', 'modified', 'unsaved'].includes(editorial.filter)
  const watched = useWatch({ control, name, disabled: !watchValue })
  const value = watchValue ? getValues(name) : watched
  const mediaUsage = field.type === 'assetUsage' ? media?.asUsage(value) : undefined
  const { errors } = useFormState({ control, name, exact: true })
  const path = editorialPath(field.name, editorial.workspace, getValues)
  const isStable = path.every(part => part && !part.startsWith('@new:'))
  const key = path.includes(null) ? undefined : JSON.stringify([field.localized ? props.locale ?? null : null, ...path])
  const label = props.actionOptions?.label ?? field.label ?? humanize(field.name)
  const filter = editorial.filter
  const hasError = Boolean(valueAt(errors, name))
  const visible = hasError || field.type === 'group' || field.type === 'array' || field.type === 'blocks' || filter === 'all' ||
    filter === 'required' && field.required || filter === 'empty' && !meaningfulValue(field, value) ||
    filter === 'unsaved' && !equalContent(value, editorial.acknowledged(name)) ||
    filter === 'modified' && (!editorial.published || diffContent(
      { fields: [field] }, { [field.name]: editorial.published(name) } as Record<string, import('@aonida/modules/browser').JsonValue>,
      { [field.name]: value } as Record<string, import('@aonida/modules/browser').JsonValue>, { stage: 'draft' },
    ).changes.length > 0) ||
    filter === 'shared' && !field.localized || filter === 'localized' && field.localized
  return <div data-editorial-field={key} data-editorial-label={label} data-editorial-form-path={field.name} data-editorial-schema-path={props.historyPath ?? field.path} data-editorial-invalid={hasError || undefined}
    data-editorial-media-model={mediaUsage?.model} data-editorial-media-id={mediaUsage?.assetId}
    data-editorial-poster-model={mediaUsage?.poster?.model} data-editorial-poster-id={mediaUsage?.poster?.assetId}
    data-editorial-search={[label, field.name, props.historyPath, field.description].filter(Boolean).join(' ')}
    tabIndex={key ? -1 : undefined} hidden={!visible || field.admin?.hidden === true}>
    <ActiveEditorTab.Provider value={activeTab && visible}>
      <FieldAvailability {...props} onFieldHistory={props.onFieldHistory && isStable ? (canonical, localized, locale, identity) =>
        props.onFieldHistory?.(canonical, localized, locale ?? props.locale, identity ?? path.filter((part): part is string => part !== null)) : undefined} copyFieldLink={key && isStable ? () => {
        void editorial.link(key).catch(() => dashboardToast.error(uiMessage('editor.document.copyFieldLinkFailed')))
      } : undefined} />
    </ActiveEditorTab.Provider>
  </div>
}

function useRowIdentity(name: string) {
  const { control } = useFormContext<FieldValues>()
  const formSegments = name.split('.')
  const rowIdPaths = formSegments.flatMap((part, index) => /^\d+$/.test(part) ? [`${formSegments.slice(0, index + 1).join('.')}.id`] : [])
  const rowIds = useWatch({ control, name: rowIdPaths, disabled: rowIdPaths.length === 0 })
  return rowIds.flatMap(id => {
    if (typeof id !== 'string') return []
    return /^(?:itm|blk)_[0-9a-hjkmnp-tv-z]{26}$/.test(id) ||
      /^new:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ? [id] : []
  }).join('/') || undefined
}

function ConditionalField(props: FieldRendererProps) {
  const { t } = useTranslation('dashboard')
  const ruleTrace = use(EditorRuleTrace)
  const rowIdentity = useRowIdentity(ruleTrace ? props.field.name : '')
  const scope = /^(translations\.l\d+|shared)\./.exec(props.field.name)?.[1] ?? ''
  const path = scope ? props.field.name.slice(scope.length + 1) : props.field.name
  const { condition, readOnly } = props.field.admin ?? {}
  const readOnlyCondition = useMemo(() => typeof readOnly === 'object' ? { not: readOnly } : undefined, [readOnly])
  const checks: WorkspaceCondition[] = []
  if (condition) checks.push({ path, condition })
  if (readOnlyCondition) checks.push({ path, condition: readOnlyCondition })
  const unavailable = useUnavailableCondition(checks, scope, scope ? 'shared' : undefined)
  const requirement = props.field.requiredWhen
  const optional = useUnavailableCondition(requirement ? [{ path, condition: requirement }] : [], scope, scope ? 'shared' : undefined)
  const visibilityResult = condition ? unavailable?.condition === condition ? 'hidden' : 'visible' : undefined
  const requiredResult = requirement ? optional ? 'not-required' : 'required' : undefined
  const readOnlyResult = !readOnlyCondition ? undefined
    : visibilityResult === 'hidden' ? 'skipped:hidden'
    : unavailable?.condition === readOnlyCondition ? 'read-only' : 'editable'
  const readOnlyRule = typeof readOnly === 'object' ? readOnly : undefined
  const dependencies = JSON.stringify([condition && comparisons(condition).map(item => item.field), requirement && comparisons(requirement).map(item => item.field), readOnlyRule && comparisons(readOnlyRule).map(item => item.field)])
  useEffect(() => {
    if (!ruleTrace) return
    const observations = [
      condition && { kind: 'visibility' as const, rule: 'condition', result: visibilityResult!, dependencies: comparisons(condition).map(item => item.field) },
      requirement && { kind: 'required' as const, rule: 'requiredWhen', result: requiredResult!, dependencies: comparisons(requirement).map(item => item.field) },
      readOnlyCondition && { kind: 'readOnly' as const, rule: 'readOnly', result: readOnlyResult!, dependencies: comparisons(readOnlyRule!).map(item => item.field) },
    ].filter((item): item is NonNullable<typeof item> => Boolean(item))
    return ruleTrace.mount(observations.map(observation => ({
      path: props.field.path.replace(/\.\d+(?=\.|$)/g, '.[]'), kind: observation.kind,
      owner: props.modelId, rule: observation.rule, dependencies: observation.dependencies,
      result: observation.result, ...(rowIdentity ? { rowIdentity } : {}),
    })))
  }, [ruleTrace, rowIdentity, props.field.path, props.modelId, condition, requirement, readOnlyCondition, visibilityResult, requiredResult, readOnlyResult, dependencies])
  if (condition && unavailable?.condition === condition) return <Text size="xsmall" className="py-2 text-ui-fg-subtle">
    {props.field.label ?? humanize(props.field.name)} · {props.field.admin?.conditionDescription ?? conditionExplanation(condition, t)}
  </Text>
  return <FieldWithInjections {...props} field={requirement ? { ...props.field, required: !optional } : props.field}
    disabled={props.disabled || Boolean(unavailable)} />
}

function conditionExplanation(condition: WorkspaceCondition['condition'], t: TFunction<'dashboard'>) {
  const field = comparisons(condition)[0]!.field
  return t('editor.fields.conditionUnavailable', { field: humanize(field.split('.').at(-1) ?? field) })
}

function useCommentAnchor(field: DashboardField, locale: string | undefined, comments?: FieldComments): FieldCommentAnchor | undefined {
  const { control, getValues } = useFormContext<FieldValues>()
  const formPath = field.name.split('.')
  const first = !comments?.workspace ? 0 : formPath[0] === 'translations' ? 2 : 1
  const path = formPath.slice(first)
  const rowPaths = path.flatMap((part, index) => /^\d+$/.test(part)
    ? [formPath.slice(0, first + index + 1).join('.')] : [])
  useWatch({ control, name: rowPaths.flatMap(row => [`${row}.id`, `${row}.type`]), disabled: !comments || !rowPaths.length })
  if (!comments || field.localized && !locale || path.some(part => !part)) return undefined
  let rowIndex = 0
  for (const [index, part] of path.entries()) {
    if (!/^\d+$/.test(part)) continue
    const row = getValues(rowPaths[rowIndex++]!)
    if (!isRecord(row) || typeof row.id !== 'string') return undefined
    if (/^itm_[0-9a-hjkmnp-tv-z]{26}$/.test(row.id)) path[index] = `@${row.id}`
    else if (/^blk_[0-9a-hjkmnp-tv-z]{26}$/.test(row.id) && typeof row.type === 'string') path[index] = `@${row.id}:${row.type}`
    else return undefined
  }
  return field.localized && locale ? { scope: 'localized', path, locale } : { scope: 'shared', path }
}

function PrimitiveListInput({ value, itemType, disabled, inputProps, onChange, onBlur }: {
  value: unknown
  itemType: 'string' | 'number' | 'boolean'
  disabled: boolean
  inputProps: { id: string; 'aria-invalid': boolean | undefined; 'aria-required': boolean | undefined; 'aria-describedby': string | undefined }
  onChange(value: string[] | number[] | boolean[]): void
  onBlur(): void
}) {
  const { t } = useTranslation('dashboard')
  const current = Array.isArray(value) ? value.map(item => String(item)).join('\n') : ''
  const [draft, setDraft] = useState(current)
  const [invalid, setInvalid] = useState(false)
  useEffect(() => { setDraft(current); setInvalid(false) }, [current])
  const commit = () => {
    const lines = draft.split(/\r?\n/).filter((line, index, list) => line !== '' || index < list.length - 1)
    const parsed: string[] | number[] | boolean[] | undefined = itemType === 'string' ? lines
      : itemType === 'number' && lines.every(line => line.trim() !== '' && Number.isFinite(Number(line))) ? lines.map(Number)
        : itemType === 'boolean' && lines.every(line => line === 'true' || line === 'false') ? lines.map(line => line === 'true')
          : undefined
    setInvalid(parsed === undefined)
    if (parsed !== undefined) onChange(parsed)
    onBlur()
  }
  return <div className="grid gap-1"><Textarea {...inputProps} rows={Math.min(8, Math.max(3, draft.split('\n').length + 1))} disabled={disabled} value={draft}
    onChange={event => { setDraft(event.target.value); setInvalid(false) }} onBlur={commit} />
    {invalid && <Text size="xsmall" role="alert" className="text-ui-fg-error">{t('editor.fields.invalidListValue', { type: itemType })}</Text>}
  </div>
}

function TagListInput({ value, disabled, inputProps, onChange, onBlur }: {
  value: unknown
  disabled: boolean
  inputProps: { id: string; 'aria-invalid': boolean | undefined; 'aria-required': boolean | undefined; 'aria-describedby': string | undefined }
  onChange(value: string[]): void
  onBlur(): void
}) {
  const current = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join('\n') : ''
  const [draft, setDraft] = useState(current)
  useEffect(() => setDraft(current), [current])
  return <Textarea {...inputProps} rows={Math.min(8, Math.max(3, draft.split('\n').length + 1))} disabled={disabled} value={draft}
    onChange={event => setDraft(event.target.value)} onBlur={() => { onChange(draft.split(/\r?\n/).map(tag => tag.trim()).filter(Boolean)); onBlur() }} />
}

function TemporalRangeInput({ value, type, disabled, inputProps, inputRef, onChange, onBlur }: {
  value: unknown
  type: 'dateRange' | 'dateTimeRange' | 'timeRange'
  disabled: boolean
  inputProps: { id: string; 'aria-invalid': boolean | undefined; 'aria-required': boolean | undefined; 'aria-describedby': string | undefined }
  inputRef(element: HTMLElement | null): void
  onChange(value: { start: string; end: string }): void
  onBlur(): void
}) {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const serialize = (item: unknown) => typeof item === 'string' ? type === 'dateTimeRange' ? toLocalDateTime(item) : item : ''
  const stored = `${String(record.start ?? '')}\n${String(record.end ?? '')}`
  const [start, setStart] = useState(serialize(record.start))
  const [end, setEnd] = useState(serialize(record.end))
  useEffect(() => { setStart(serialize(record.start)); setEnd(serialize(record.end)) }, [stored, type])
  const commit = () => {
    onBlur()
    if (!start || !end) return
    const normalize = (item: string) => type === 'dateTimeRange' ? new Date(item).toISOString() : item
    if (type !== 'dateTimeRange' || Number.isFinite(Date.parse(start)) && Number.isFinite(Date.parse(end))) onChange({ start: normalize(start), end: normalize(end) })
  }
  const inputType = type === 'dateRange' ? 'date' : type === 'timeRange' ? 'time' : 'datetime-local'
  return <div className="grid grid-cols-2 gap-2">
    <Input {...inputProps} ref={inputRef} type={inputType} disabled={disabled} value={start} onChange={event => setStart(event.target.value)} onBlur={commit} />
    <Input aria-label={`${inputProps.id} end`} type={inputType} disabled={disabled} value={end} onChange={event => setEnd(event.target.value)} onBlur={commit} />
  </div>
}

function FieldControl({ field, disabled: inheritedDisabled, modelId, client, locale, localeMetadata, onFieldHistory, historyPath = field.path, headerStatus, showOptional = true, actionOptions, comments, commentLabel, copyFieldLink }: FieldRendererProps) {
  const ruleTrace = use(EditorRuleTrace)
  const { commentAnchorKey } = useModelContributions('comments')
  const { RichTextFieldEditor } = useModelContributions('content')
  const { AssetUsageControl, asUsage } = useModelContributions('media')
  const { t, i18n } = useTranslation('dashboard')
  const disabled = inheritedDisabled || field.admin?.readOnly === true
  const dashboardToast = useDashboardToast()
  const previewText = useContext(PreviewText)
  const onPreviewInput = previewText && !field.sensitive && !field.encrypted && historyPath !== 'slug' &&
    (field.type === 'text' || field.type === 'textarea')
    ? (event: React.FormEvent<HTMLInputElement | HTMLTextAreaElement>) => previewText(historyPath, event.currentTarget.value, false, field.name)
    : undefined
  const { control, getValues, getFieldState, register, setValue } = useFormContext<FieldValues>()
  const extensions = useContext(DashboardExtensionsContext)
  const CustomEditor = field.rendererModule
    ? extensions.find(extension => extension.id === field.rendererModule)?.fields?.find(editor => editor.type === field.type)?.component
    : undefined
  const name = field.name as Path<FieldValues>
  const { errors } = useFormState({ control, name, exact: true })
  const defaultFromPath = field.defaultFrom ? [...field.name.split('.').slice(0, -1), field.defaultFrom].join('.') as Path<FieldValues> : undefined
  const defaultFromValue = useWatch({ control, name: defaultFromPath ?? name, disabled: !defaultFromPath })
  const trackLength = field.minLength !== undefined || field.maxLength !== undefined
  const currentValue = useWatch({ control, name, disabled: !defaultFromPath && !trackLength && field.defaultValue === undefined })
  useEffect(() => {
    if (!ruleTrace || field.type !== 'computed' && field.type !== 'generated') return
    return ruleTrace.mount([{ path: field.path.replace(/\.\d+(?=\.|$)/g, '.[]'), kind: 'computed', owner: modelId,
      rule: field.type === 'computed' ? 'server-computed' : 'server-generated', dependencies: [], result: 'server-managed' }])
  }, [ruleTrace, field.path, field.type, modelId])
  const optionsFromPath = field.optionsFrom ? [...field.name.split('.').slice(0, -1), field.optionsFrom.field].join('.') as Path<FieldValues> : undefined
  const optionsFromValue = useWatch({ control, name: optionsFromPath ?? name, disabled: !optionsFromPath })
  useEffect(() => {
    if (!defaultFromPath || defaultFromValue === undefined || currentValue !== undefined && currentValue !== null && currentValue !== '' || getFieldState(name).isDirty) return
    setValue(name, defaultFromValue, { shouldDirty: false, shouldTouch: false, shouldValidate: false })
  }, [currentValue, defaultFromPath, defaultFromValue, getFieldState, name, setValue])
  const characters = typeof currentValue === 'string' ? currentValue.length : 0
  const lengthStatus = characters > 0 && field.minLength !== undefined && characters < field.minLength
    ? t('editor.fields.belowMinimumLength')
    : characters > 0 && field.maxLength !== undefined && characters > field.maxLength
      ? t('editor.fields.aboveMaximumLength')
      : undefined
  const error = useFieldError(errors, field.name, t) ?? (disabled ? undefined : lengthStatus)
  const label = field.label ?? humanize(field.name)
  const placeholder = resolveDashboardText(field.placeholder, i18n.language)
  const prefix = resolveDashboardText(field.prefix, i18n.language)
  const suffix = resolveDashboardText(field.suffix, i18n.language)
  const sourceKey = optionsFromValue == null ? '' : String(optionsFromValue)
  const dynamicOptions = optionsFromPath && field.optionsFrom && Object.hasOwn(field.optionsFrom.choices, sourceKey) ? field.optionsFrom.choices[sourceKey] ?? [] : []
  const options = optionsFromPath ? dynamicOptions.map(option => ({ value: option.value, label: resolveDashboardText(option.label, i18n.language) ?? option.value })) : field.options ?? []
  const anchor = useCommentAnchor(field, locale, comments)
  const defaultHistory = onFieldHistory && field.trackChanges !== false ? () => onFieldHistory(historyPath.replaceAll('[]', ''), field.localized, locale) : undefined
  const editorial = useContext(EditorialFields)
  const insideFieldFocus = useContext(FieldFocusContext)
  const prompt = useDashboardPrompt()
  const features = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const [focused, setFocused] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [pasteHistory, setPasteHistory] = useState<{ epoch: number; before: unknown; after: unknown; undone: boolean }>()
  const pasteInFlight = useRef(false)
  const mounted = useRef(true)
  const actionEnabled = useRef(!disabled)
  const focusOpener = useRef<HTMLButtonElement>(null)
  const jsonEditorSession = useRef<JsonEditorSession>({})
  actionEnabled.current = !disabled
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const repeatable = field.type === 'array' || field.type === 'blocks' || field.type === 'table'
  const sameScope = (fields: readonly DashboardField[]): boolean => fields.every(child =>
    child.localized === field.localized && sameScope(child.fields ?? []))
  const mixedGroup = field.type === 'group' && !sameScope(field.fields ?? [])
  const fieldHasUnparsedInput = () => hasUnparsedField({ field: getFieldState(name).error })
  const canFocus = !insideFieldFocus && !focused
  const focusLabel = actionOptions?.label ?? label
  const textDirection = field.localized && locale ? localeMetadata?.[locale]?.direction : undefined
  const restoreFocus = () => (actionOptions?.triggerRef ?? focusOpener).current?.focus({ preventScroll: true })
  const renderInFocus = (surface: ReactNode, wide = false) => focused ? <FieldFocusModal label={focusLabel} readOnly={disabled} wide={wide}
    canClose={() => field.type === 'json' || !fieldHasUnparsedInput()} onClose={() => setFocused(false)} restoreFocus={restoreFocus}>{surface}</FieldFocusModal> : surface
  const paste = async () => {
    if (pasteInFlight.current || disabled) return
    const previous = structuredClone(getValues(name))
    const epoch = editorial?.historyEpoch() ?? 0
    pasteInFlight.current = true
    setPasting(true)
    try {
      const pasted = await pasteEditorialValue(field, field.localized ? locale : undefined, { features, loadFeatures })
      const value = withTemporaryStructureIds(field, pasted)
      if (meaningfulValue(field, previous) && !await prompt(t => ({
        title: t('editor.fields.pasteReplaceTitle'), description: t('editor.fields.pasteReplaceDescription'),
        confirmText: t('editor.fields.replaceValue'), confirmIcon: icons.action.replace, cancelText: t('common.actions.cancel'),
      }))) return
      if (!mounted.current || !actionEnabled.current || (editorial?.historyEpoch() ?? 0) !== epoch || stable(getValues(name)) !== stable(previous)) {
        dashboardToast.error(uiMessage('editor.fields.pasteTargetChanged'))
        return
      }
      setValue(name, value, { shouldDirty: true, shouldValidate: true })
      setPasteHistory({ epoch, before: previous, after: value, undone: false })
    } catch (error) {
      dashboardToast.error(error instanceof EditorialClipboardError ? uiMessage(`editor.document.clipboard.${error.reason}`) : uiMessage('editor.fields.pasteFailed'))
    } finally { pasteInFlight.current = false; if (mounted.current) setPasting(false) }
  }
  const availablePasteHistory = pasteHistory?.epoch === (editorial?.historyEpoch() ?? 0) ? pasteHistory : undefined
  const travelPaste = () => {
    if (!availablePasteHistory || disabled || getFieldState(name).error?.type === 'parse') return
    const { before, after, undone } = availablePasteHistory
    if (stable(getValues(name)) !== stable(undone ? before : after)) {
      setPasteHistory(undefined)
      dashboardToast.info(uiMessage('editor.fields.pasteHistoryExpired'))
      return
    }
    const value = undone ? after : before
    const empty = field.type === 'group' ? {} : null
    setValue(name, value === undefined ? empty : structuredClone(value), { shouldDirty: true, shouldValidate: true })
    setPasteHistory({ ...availablePasteHistory, before: before === undefined ? empty : before, undone: !undone })
  }
  const copy = () => {
    const value = getValues(name)
    if (value === undefined) { dashboardToast.info(uiMessage('editor.fields.noValueToCopy')); return }
    void copyEditorialValue(field, value, field.localized ? locale : undefined)
      .then(() => dashboardToast.success(uiMessage('editor.fields.valueCopied')))
      .catch(error => dashboardToast.error(error instanceof EditorialClipboardError ? uiMessage(`editor.document.clipboard.${error.reason}`) : uiMessage('editor.fields.copyValueFailed')))
  }

  const anchorKey = anchor ? commentAnchorKey(anchor) : undefined
  const selections = comments?.selections
  const discussionSelections = useMemo(() => selections?.flatMap(({ threadId, anchor, range }) =>
    commentAnchorKey(anchor) === anchorKey ? [{ threadId, selectedText: range.quote, start: range.start, end: range.end,
      sourceVersion: range.sourceVersion, sourceUpdatedAt: range.sourceUpdatedAt }] : []), [anchorKey, selections])

  const fieldActionProps: ComponentProps<typeof FieldActions> = {
    ...actionOptions,
    label: focusLabel,
    description: actionOptions?.description ?? field.description,
    triggerRef: actionOptions?.triggerRef ?? focusOpener,
    onUseDefault: actionOptions?.onUseDefault ?? (!disabled && field.defaultValue !== undefined && supportsDefaultReset(field.type)
      ? () => setValue(name, cloneFieldDefault(field, field.defaultValue), { shouldDirty: true, shouldValidate: true }) : undefined),
    onCopyLink: copyFieldLink,
    onFocus: canFocus ? () => requestAnimationFrame(() => {
      if (!mounted.current) return
      if (field.type !== 'json' && fieldHasUnparsedInput()) dashboardToast.error(uiMessage('validation.invalidJson'))
      else setFocused(true)
    }) : undefined,
    onCopyValue: !mixedGroup && !field.sensitive ? copy : undefined,
    onPasteValue: !disabled && !pasting && !repeatable && !mixedGroup ? () => void paste() : undefined,
    onUndo: !disabled && availablePasteHistory && !availablePasteHistory.undone ? travelPaste : undefined,
    onRedo: !disabled && availablePasteHistory?.undone ? travelPaste : undefined,
    onHistory: actionOptions ? actionOptions.onHistory : defaultHistory,
    onComments: anchor && comments ? opener => comments.open({ anchor, label: commentLabel ?? label }, opener) : undefined,
    unresolvedComments: anchor && comments ? comments.counts[commentAnchorKey(anchor)] : undefined,
  }
  const fieldActions = <FieldActions {...fieldActionProps} />
  const controlId = `field-${field.path}`
  const controlAssociation = {
    id: controlId,
    'aria-invalid': error ? true : undefined,
    'aria-labelledby': `${controlId}-label`,
    'aria-describedby': [field.description && `${controlId}-description`, error && `${controlId}-error`].filter(Boolean).join(' ') || undefined,
  }
  const a11y = { ...controlAssociation, 'aria-required': !disabled && field.required || undefined }
  if (field.type === 'group') return renderInFocus(<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 border-t border-ui-border-base py-1.5">
    <details open data-editorial-section className="group/group-field min-w-0">
      <summary id={controlId} data-editorial-control aria-invalid={a11y['aria-invalid']} aria-describedby={a11y['aria-describedby']}
        className="flex min-h-7 cursor-pointer list-none items-center gap-2 txt-small-plus [&::-webkit-details-marker]:hidden">
        <Icon icon={icons.control.right} className="shrink-0 group-open/group-field:rotate-90" /><span className="min-w-0 wrap-anywhere">
        {label}{field.required ? <RequiredFieldText /> : showOptional && <FieldOptionalText className="ms-2" />}</span>
        {!field.localized && <Icon icon={icons.localization.shared} size={14} className="text-ui-fg-subtle" aria-label={t('editor.fields.sharedLabel')} />}
      </summary>
      <div className="grid min-w-0 gap-1 border-s border-ui-border-base ps-3">
        {field.description && <Text size="xsmall" id={`${controlId}-description`} className="text-ui-fg-subtle">{field.description}</Text>}
        {field.imageMap && field.fields?.some(child => child.name === 'source') && field.fields.some(child => child.name === 'markers') &&
          <Suspense fallback={<Text size="small" role="status">{t('editor.fields.loadingContent')}</Text>}>
            <ImageMapFieldControl client={client} field={field} disabled={disabled || field.fields.some(child => child.readOnly)} />
          </Suspense>}
        {renderAdminFields((field.fields ?? []).map(child => ({ ...child, name: `${field.name}.${child.name}`, path: `${field.path}.${child.name}` })), child => <FieldRenderer key={child.path}
          field={child} historyPath={field.fields?.find(original => original.name === child.name.slice(child.name.lastIndexOf('.') + 1))?.path ?? child.path}
          disabled={disabled} modelId={modelId} client={client} locale={locale} localeMetadata={localeMetadata} onFieldHistory={onFieldHistory} comments={comments} />, 'h4')}
      </div>
    </details>
    <div className="flex min-h-7 items-center empty:hidden">{fieldActions}</div>
    <FieldError id={`${controlId}-error`} className="col-span-full" reserveSpace>{error}</FieldError>
  </div>)
  if (field.type === 'array' || field.type === 'blocks') return <ArrayEditor field={field} disabled={disabled} modelId={modelId} client={client} locale={locale} localeMetadata={localeMetadata} onFieldHistory={onFieldHistory} showOptional={showOptional} headerStatus={headerStatus} actions={fieldActionProps} comments={comments} renderSurface={renderInFocus} />
  const layout = (content: ReactNode, inlineControl = false) => <FieldLayout id={controlId} label={[label, field.encrypted && t('editor.fields.encryptedValue'), field.sensitive && t('editor.fields.sensitiveValue')].filter(Boolean).join(' · ')}
    required={field.required} showOptional={showOptional} description={field.description} shared={!field.localized}
    error={error} actions={fieldActions} inlineControl={inlineControl} status={headerStatus}
    labelAsText={!CustomEditor && ['assetUsage', 'table', 'rating', 'alignment', 'multiSelect', 'checkboxGroup', 'radioGroup', 'segmentedControl', 'buttonGroup', 'cardSelect'].includes(field.type)}
    reserveValidation={field.type !== 'computed' && field.type !== 'generated'} metadata={inlineControl ? undefined : <FieldMetadata field={field} value={currentValue} />}>
    {content}
  </FieldLayout>
  if (field.type === 'table') return renderInFocus(layout(<Controller control={control} name={name} rules={{ validate: value => {
    const result = validateTableInput(field, value,
      (row, column) => t('editor.fields.table.requiredCell', { row, column }), () => t('validation.required'))
    ruleTrace?.record({ path: field.path.replace(/\.\d+(?=\.|$)/g, '.[]'), kind: 'validation', owner: modelId,
      rule: 'table-input', dependencies: [], result: result === true ? 'valid' : 'invalid' })
    return result
  } }} render={({ field: input }) =>
      <TableEditor field={field} value={input.value} disabled={disabled} onChange={input.onChange} id={controlId}
        labelledBy={a11y['aria-labelledby']} describedBy={a11y['aria-describedby']} invalid={a11y['aria-invalid']} />
    } />), true)
  if (field.type === 'computed' || field.type === 'generated') return renderInFocus(layout(
    <Controller control={control} name={name} render={({ field: input }) => <Input {...a11y} readOnly disabled
      value={input.value == null ? '' : typeof input.value === 'string' || typeof input.value === 'number' || typeof input.value === 'boolean'
        ? String(input.value) : JSON.stringify(input.value)} placeholder={placeholder} /> } />,
  ))
  if (field.type === 'checkbox' && !CustomEditor) return renderInFocus(layout(
    <Controller control={control} name={name} render={({ field: input }) =>
      <Switch {...a11y} data-editorial-control ref={input.ref} disabled={disabled} checked={input.value === true}
        onCheckedChange={input.onChange} onBlur={input.onBlur} aria-labelledby={`${controlId}-label`} />} />,
    true,
  ))
  if (field.type === 'userReference' && field.nativeUserDirectory && !CustomEditor) return <NativeUserReferenceEditor field={field}
    client={client} modelId={modelId} disabled={disabled} describedBy={a11y['aria-describedby']} invalid={a11y['aria-invalid']} renderSurface={(content, wide) => renderInFocus(layout(content), wide)} />
  if (field.type === 'relationship' && !CustomEditor) return <RelationshipEditor field={field}
    client={client} locale={locale} disabled={disabled} describedBy={a11y['aria-describedby']} invalid={a11y['aria-invalid']} renderSurface={(content, wide) => renderInFocus(layout(content), wide)} />
  if (field.type === 'polymorphicRelationship' && !CustomEditor) return <PolymorphicRelationshipEditor field={field}
    client={client} locale={locale} disabled={disabled} describedBy={a11y['aria-describedby']} invalid={a11y['aria-invalid']} renderSurface={(content, wide) => renderInFocus(layout(content), wide)} />
  if (field.type === 'union' && !CustomEditor) return renderInFocus(layout(<Controller control={control} name={name} render={({ field: input }) => {
    const current = input.value && typeof input.value === 'object' && !Array.isArray(input.value) ? input.value as Record<string, unknown> : {}
    const variant = field.variants?.find(item => item.id === current.type) ?? field.variants?.[0]
    const changeVariant = (id: string) => {
      const selected = field.variants?.find(item => item.id === id)
      if (selected) input.onChange({ type: selected.id, value: selected.valueType === 'boolean' ? false : selected.valueType === 'number' ? 0 : '' })
    }
    return <div className="grid gap-2 sm:grid-cols-[minmax(8rem,0.4fr)_minmax(0,1fr)]">
      <Select value={variant?.id ?? ''} onValueChange={changeVariant} disabled={disabled}>
        <Select.Trigger aria-label={`${label} type`} aria-describedby={a11y['aria-describedby']} aria-invalid={a11y['aria-invalid']}><Select.Value /></Select.Trigger>
        <Select.Content>{field.variants?.map(item => <Select.Item key={item.id} value={item.id}>{resolveDashboardText(item.label, i18n.language) ?? item.id}</Select.Item>)}</Select.Content>
      </Select>
      {variant?.valueType === 'boolean' ? <Switch {...a11y} checked={current.value === true} disabled={disabled} onCheckedChange={value => input.onChange({ type: variant.id, value })} aria-label={label} /> :
        <Input {...a11y} ref={input.ref} onBlur={input.onBlur} disabled={disabled} type={variant?.valueType === 'number' ? 'number' : 'text'}
          value={current.value == null ? '' : String(current.value)} onChange={event => input.onChange({ type: variant?.id, value: variant?.valueType === 'number' ? event.target.value === '' ? null : Number(event.target.value) : event.target.value })} />}
    </div>
  }} />))
  const numeric = ['number', 'integer', 'percentage'].includes(field.type)
  const scalarInputProps = {
    ...a11y,
    onInput: onPreviewInput,
    lang: field.type === 'text' && textDirection ? locale : undefined,
    dir: field.type === 'text' ? textDirection : undefined,
    placeholder,
    type: numeric ? 'number' : field.type === 'date' ? 'date' : field.type === 'email' ? 'email' : field.type === 'telephone' ? 'tel' : field.type === 'url' || field.type === 'externalReference' ? 'url' : 'text',
    step: ['integer', 'rating'].includes(field.type) ? 1 : 'step' in field ? field.step : 'precision' in field && field.precision !== undefined ? 10 ** -field.precision : field.type === 'number' ? 'any' : undefined,
    inputMode: numeric ? 'decimal' as const : undefined,
    disabled,
    min: field.type === 'percentage' ? field.min ?? 0 : field.min,
    max: field.type === 'percentage' ? field.max ?? 100 : field.max,
    maxLength: field.maxLength,
    ...register(name, numeric ? { setValueAs: value => value === '' ? null : Number(value) } : {}),
  }
  const surface = layout(CustomEditor ? <Controller control={control} name={name} render={({ field: input }) =>
      <CustomEditor field={field} model={modelId} locale={field.localized ? locale : undefined} disabled={disabled}
        value={input.value as JsonValue | undefined} inputProps={a11y} inputRef={input.ref} onBlur={input.onBlur}
        onChange={value => { if (!disabled) input.onChange(value) }} />
    } /> : field.type === 'link' ? <Controller control={control} name={name} render={({ field: input }) =>
      <LinkFieldControl client={client} locale={locale} value={input.value} disabled={disabled} fieldId={controlId}
        describedBy={a11y['aria-describedby']} invalid={a11y['aria-invalid']} onChange={input.onChange} />
    } /> : field.type === 'assetUsage' && field.relationTo ? <Controller control={control} name={name} render={({ field: input }) =>
      <AssetUsageControl client={client} model={field.relationTo!} usage={asUsage(input.value)} disabled={disabled}
        inputId={controlId} describedBy={a11y['aria-describedby']} invalid={a11y['aria-invalid']} onChange={input.onChange} />
    } /> : field.type === 'measurement' && field.measurement ? <Suspense fallback={<Text size="small" role="status">{t('editor.fields.loadingContent')}</Text>}>
      <Controller control={control} name={name} render={({ field: input }) =>
        <MeasurementFieldControl config={field.measurement!} value={input.value} disabled={disabled}
          inputProps={a11y} inputRef={input.ref} onBlur={input.onBlur} onChange={input.onChange} />} />
    </Suspense> : field.type === 'telephone' ? <Suspense fallback={<Text size="small" role="status">{t('editor.fields.loadingContent')}</Text>}>
      <Controller control={control} name={name} render={({ field: input }) =>
        <TelephoneFieldControl field={field} disabled={disabled} value={typeof input.value === 'string' ? input.value : ''}
          inputProps={a11y} inputRef={input.ref} onBlur={input.onBlur} onChange={input.onChange} />} />
    </Suspense> : field.type === 'richText' ? <Suspense fallback={<Text className="p-3 text-ui-fg-subtle" size="small" role="status">{t('editor.fields.loadingRichText')}</Text>}>
      <RichTextFieldEditor field={field} disabled={disabled} name={name} client={client} locale={locale} focused={focused}
        direction={textDirection} discussionSelections={discussionSelections}
        onDiscussionMappings={(mappings, value) => { if (anchor) comments?.mapSelections?.(anchor, mappings, value) }}
        focusLabel={focusLabel} describedBy={a11y['aria-describedby']} invalid={Boolean(error)}
        onCloseFocus={() => setFocused(false)} restoreFieldFocus={restoreFocus} />
    </Suspense> : field.type === 'textarea' ? <Textarea {...a11y} onInput={onPreviewInput} lang={textDirection ? locale : undefined} dir={textDirection}
      rows={field.minRows ?? 4} maxLength={field.maxLength} disabled={disabled} {...register(name)} />
    : field.type === 'icon' ? <Suspense fallback={<Text size="small" role="status">{t('editor.fields.loadingContent')}</Text>}>
      <Controller control={control} name={name} render={({ field: input }) => <IconFieldControl field={field} disabled={disabled} value={input.value}
        inputProps={a11y} inputRef={input.ref} onBlur={input.onBlur} onChange={input.onChange} />} />
    </Suspense> : field.type === 'color' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = typeof input.value === 'string' ? input.value : ''
      const chooseColor = (color: string) => input.onChange(color)
      const palette = field.palette ?? []
      return <div className="grid gap-2">
        {palette.length > 0 ? <div role="group" {...controlAssociation} className="flex flex-wrap gap-2">
          {palette.map(color => <IconButton key={color} type="button" size="small" variant="outline" disabled={disabled} aria-label={color} aria-pressed={current.toLowerCase() === color.toLowerCase()} onClick={() => chooseColor(color)} className="rounded-full border-2" style={{ backgroundColor: color }} />)}
        </div> : field.alpha ? <Input {...a11y} ref={input.ref} onBlur={input.onBlur} disabled={disabled} value={current} placeholder={placeholder ?? '#RRGGBBAA'} onChange={event => input.onChange(event.target.value)} /> :
          <Input {...a11y} type="color" ref={input.ref} onBlur={input.onBlur} disabled={disabled} value={/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(current) ? current : '#000000'} onChange={event => input.onChange(event.target.value)} />}
        {palette.length > 0 && <span className="text-xs text-ui-fg-subtle">{current || t('common.actions.blank')}</span>}
        {!field.required && <Button type="button" size="sm" variant="ghost" disabled={disabled || !current} onClick={() => input.onChange(null)}>{t('editor.fields.clearDate')}</Button>}
      </div>
    }} /> : field.type === 'slug' ? <SlugControl name={name} source={field.source}
      inputProps={a11y} placeholder={placeholder} disabled={disabled} /> : field.type === 'code' ? <Suspense fallback={<Text size="small" role="status">{t('editor.fields.loadingContent')}</Text>}>
      <Controller control={control} name={name} render={({ field: input }) => <CodeFieldControl value={input.value} language={field.language} disabled={disabled}
        inputProps={a11y} inputRef={input.ref} onBlur={input.onBlur} onChange={input.onChange} />} />
    </Suspense> : field.type === 'markdown' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = typeof input.value === 'string' ? input.value : ''
      return <div className="grid gap-3">
        <Textarea {...a11y} ref={input.ref} onBlur={input.onBlur} disabled={disabled} value={current} placeholder={placeholder} onChange={event => input.onChange(event.target.value)} />
        <div className="rounded-md border p-3"><p className="mb-2 text-xs font-medium text-ui-fg-subtle">{t('editor.fields.markdownPreview')}</p>
          {current ? <MarkdownPreview value={current} /> : <Text size="small" className="text-ui-fg-subtle">{t('common.actions.blank')}</Text>}</div>
      </div>
    }} /> : field.type === 'bigInteger' || field.type === 'decimal' ? <Controller control={control} name={name} render={({ field: input }) => <Input {...a11y} type="text" inputMode="decimal" disabled={disabled} ref={input.ref} onBlur={input.onBlur}
      value={typeof input.value === 'string' ? input.value : ''} onChange={input.onChange} placeholder={placeholder} /> } /> : field.type === 'money' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = input.value && typeof input.value === 'object' && !Array.isArray(input.value) ? input.value as Record<string, unknown> : {}
      const currencies = field.currencies ?? []
      return <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
        <Input {...a11y} type="text" inputMode="decimal" disabled={disabled} ref={input.ref} onBlur={input.onBlur} value={typeof current.amount === 'string' ? current.amount : ''}
          placeholder={placeholder ?? '0.00'} onChange={event => input.onChange({ amount: event.target.value, currency: current.currency ?? currencies[0] ?? '' })} />
        {currencies.length ? <Select value={typeof current.currency === 'string' ? current.currency : currencies[0]} onValueChange={currency => input.onChange({ amount: current.amount ?? '', currency })} disabled={disabled}>
          <Select.Trigger aria-label={`${label} currency`} aria-describedby={a11y['aria-describedby']} aria-invalid={a11y['aria-invalid']}><Select.Value /></Select.Trigger><Select.Content>{currencies.map(currency => <Select.Item key={currency} value={currency}>{currency}</Select.Item>)}</Select.Content>
        </Select> : <Input aria-label={`${label} currency`} aria-describedby={a11y['aria-describedby']} aria-invalid={a11y['aria-invalid']} disabled={disabled} value={typeof current.currency === 'string' ? current.currency : ''} maxLength={3}
          onChange={event => input.onChange({ amount: current.amount ?? '', currency: event.target.value.toUpperCase() })} />}
      </div>
    }} /> : field.type === 'numberRange' || field.type === 'decimalRange' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = input.value && typeof input.value === 'object' && !Array.isArray(input.value) ? input.value as Record<string, unknown> : {}
      const exact = field.type === 'decimalRange'
      const change = (key: 'start' | 'end', value: string) => input.onChange({ start: current.start ?? '', end: current.end ?? '', [key]: exact ? value : value === '' ? '' : Number(value) })
      return <div className="grid grid-cols-2 gap-2">
        <Input {...a11y} type={exact ? 'text' : 'number'} inputMode={exact ? 'decimal' : undefined} disabled={disabled} ref={input.ref} onBlur={input.onBlur}
          value={current.start == null ? '' : String(current.start)} onChange={event => change('start', event.target.value)} placeholder={t('editor.fields.rangeStart')} />
        <Input aria-label={`${label} ${t('editor.fields.rangeEnd')}`} aria-describedby={a11y['aria-describedby']} aria-invalid={a11y['aria-invalid']} type={exact ? 'text' : 'number'} inputMode={exact ? 'decimal' : undefined} disabled={disabled}
          value={current.end == null ? '' : String(current.end)} onBlur={input.onBlur} onChange={event => change('end', event.target.value)} placeholder={t('editor.fields.rangeEnd')} />
      </div>
    }} /> : field.type === 'dateRange' || field.type === 'dateTimeRange' || field.type === 'timeRange' ? <Controller control={control} name={name} render={({ field: input }) => <TemporalRangeInput value={input.value} type={field.type as 'dateRange' | 'dateTimeRange' | 'timeRange'} disabled={disabled}
      inputProps={a11y} inputRef={input.ref} onChange={input.onChange} onBlur={input.onBlur} />} /> : field.type === 'time' ? <Controller control={control} name={name} render={({ field: input }) => <Input {...a11y} ref={input.ref} type="time" step="1" disabled={disabled}
      value={typeof input.value === 'string' ? input.value : ''} onChange={event => input.onChange(event.target.value || null)} onBlur={input.onBlur} />} /> : field.type === 'duration' ? <Controller control={control} name={name} render={({ field: input }) => {
      const factor = field.unit === 'hours' ? 3600 : field.unit === 'minutes' ? 60 : 1
      return <div className="flex items-center gap-2"><Input {...a11y} ref={input.ref} type="number" min={field.min === undefined ? 0 : field.min / factor} max={field.max === undefined ? undefined : field.max / factor} step="1"
        value={typeof input.value === 'number' ? input.value / factor : ''} disabled={disabled} onBlur={input.onBlur} onChange={event => input.onChange(event.target.value === '' ? null : Number(event.target.value) * factor)} />
        <Text size="small" className="text-ui-fg-subtle">{field.unit ?? 'seconds'}</Text></div>
    }} /> : field.type === 'geolocation' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = input.value && typeof input.value === 'object' && !Array.isArray(input.value) ? input.value as Record<string, unknown> : {}
      const update = (key: 'latitude' | 'longitude', raw: string) => input.onChange({ ...current, [key]: raw === '' ? null : Number(raw) })
      return <div className="grid grid-cols-2 gap-2">
        {(['latitude', 'longitude'] as const).map((key, index) => <Input key={key} {...(index === 0 ? a11y : { 'aria-label': `${label} ${t(`editor.fields.${key}`)}` })} ref={index === 0 ? input.ref : undefined} type="number" step="any" min={key === 'latitude' ? -90 : -180} max={key === 'latitude' ? 90 : 180} disabled={disabled} onBlur={input.onBlur} value={typeof current[key] === 'number' ? current[key] : ''} placeholder={t(`editor.fields.${key}`)} onChange={event => update(key, event.target.value)} />)}
      </div>
    }} /> : field.type === 'address' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = input.value && typeof input.value === 'object' && !Array.isArray(input.value) ? input.value as Record<string, unknown> : {}
      const keys = ['line1', 'line2', 'locality', 'region', 'postalCode', 'country'] as const
      return <div className="grid gap-2 sm:grid-cols-2">
        {keys.map((key, index) => <Input key={key} {...(index === 0 ? a11y : { 'aria-label': `${label} ${t(`editor.fields.address.${key}`)}` })} ref={index === 0 ? input.ref : undefined} disabled={disabled} maxLength={256} onBlur={input.onBlur} value={typeof current[key] === 'string' ? current[key] : ''} placeholder={t(`editor.fields.address.${key}`)} onChange={event => input.onChange({ ...current, [key]: event.target.value })} />)}
      </div>
    }} /> : field.type === 'slider' ? <Controller control={control} name={name} render={({ field: input }) => <div className="flex items-center gap-3">
      <Input {...a11y} type="range" ref={input.ref} onBlur={input.onBlur} disabled={disabled} min={field.min} max={field.max} step={field.step ?? 1}
        value={typeof input.value === 'number' ? input.value : field.min} onChange={event => input.onChange(Number(event.target.value))} />
      <span className="min-w-12 text-end text-sm tabular-nums">{String(input.value ?? field.min)}</span>
    </div>} /> : field.type === 'rating' ? <Controller control={control} name={name} render={({ field: input }) => <div role="group" {...controlAssociation} className="flex flex-wrap gap-1">
      {Array.from({ length: field.max ?? 5 }, (_, index) => index + 1).map(value => <IconButton key={value} type="button" size="small" variant="ghost" disabled={disabled} aria-label={`${value}`} aria-pressed={typeof input.value === 'number' && input.value >= value}
        onClick={() => input.onChange(value)} className={typeof input.value === 'number' && input.value >= value ? 'text-amber-500' : 'text-ui-fg-subtle'}>★</IconButton>)}
      {!field.required && <Button type="button" size="sm" variant="ghost" disabled={disabled || !input.value} onClick={() => input.onChange(null)}>{t('editor.fields.clearDate')}</Button>}
    </div>} /> : field.type === 'alignment' ? <Controller control={control} name={name} render={({ field: input }) => <div role="group" {...controlAssociation} className="flex flex-wrap gap-2">
      {(['left', 'center', 'right', 'justify'] as const).map(value => <Button key={value} type="button" size="sm" variant={input.value === value ? 'secondary' : "secondary"} aria-pressed={input.value === value} disabled={disabled} onClick={() => input.onChange(value)}>{humanize(value)}</Button>)}
    </div>} /> : field.optionSource ? <ContextualSelect field={field} source={field.optionSource}
      client={client} disabled={disabled} modelId={modelId} locale={locale} controlId={controlId} />
    : field.type === 'multiSelect' || field.type === 'checkboxGroup' ? <Controller control={control} name={name} render={({ field: input }) => {
      const selected = Array.isArray(input.value) ? input.value.filter((value): value is string => typeof value === 'string') : []
      return <div role="group" {...controlAssociation} className="grid gap-2">{options.map(option => <label key={option.value} className="flex items-center gap-2 text-sm">
        <Checkbox checked={selected.includes(option.value)} disabled={disabled} onCheckedChange={checked => input.onChange(checked ? [...selected, option.value] : selected.filter(value => value !== option.value))} />{option.label}
      </label>)}</div>
    }} /> : field.type === 'radioGroup' ? <Controller control={control} name={name} render={({ field: input }) => <RadioGroup {...a11y} className="flex flex-wrap gap-3" disabled={disabled} value={typeof input.value === 'string' ? input.value : ''} onValueChange={input.onChange}>
      {options.map((option, index) => { const id = `${controlId}-radio-${index}`; return <div key={option.value} className="flex items-center gap-2"><RadioGroup.Item id={id} value={option.value} /><Label htmlFor={id}>{option.label}</Label></div> })}
    </RadioGroup>} /> : ['segmentedControl', 'buttonGroup', 'cardSelect'].includes(field.type) ? <Controller control={control} name={name} render={({ field: input }) => <div role="group" {...controlAssociation} className="flex flex-wrap gap-2">
      {options.map(option => <Button key={option.value} type="button" size={field.type === 'cardSelect' ? "default" : "sm"} variant={input.value === option.value ? 'secondary' : "secondary"} aria-pressed={input.value === option.value}
        disabled={disabled} onClick={() => input.onChange(option.value)}>{option.label}</Button>)}
    </div>} /> : field.type === 'select' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = options.find(option => option.value === input.value) ?? null
      return <div className="flex min-w-0 items-center gap-2">
        <Combobox.Root items={options} value={current} disabled={disabled}
          itemToStringLabel={option => option.label} itemToStringValue={option => option.value}
          isItemEqualToValue={(option, value) => option.value === value.value}
          filter={(option, query) => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())}
          onValueChange={option => input.onChange(option?.value ?? null)}>
          <Combobox.Trigger {...a11y} data-editorial-control ref={input.ref} onBlur={input.onBlur}
            aria-labelledby={`${controlId}-label ${controlId}-selected`} className="min-w-0">
            <span id={`${controlId}-selected`} className={current ? 'truncate' : 'truncate text-ui-fg-subtle'}>{current?.label ?? t('editor.fields.selectPlaceholder')}</span>
          </Combobox.Trigger>
          <Combobox.Content>
            <Combobox.Input aria-label={t('editor.fields.searchOptions')} />
            <Combobox.Empty>{t('editor.fields.noMatchingOptions')}</Combobox.Empty>
            <Combobox.List><Combobox.Collection>{option => <Combobox.Item key={option.value} value={option}>{option.label}</Combobox.Item>}</Combobox.Collection></Combobox.List>
          </Combobox.Content>
        </Combobox.Root>
        {!field.required && <Button type="button" size="sm" variant="ghost" disabled={disabled || !current} onClick={() => input.onChange(null)}>{t('editor.fields.clearDate')}</Button>}
      </div>
    }} /> : field.type === 'datetime' || field.type === 'date' ? <Controller control={control} name={name} render={({ field: input }) => {
      const current = typeof input.value === 'string' ? input.value : ''
      const localValue = field.type === 'datetime' ? toLocalDateTime(current) : current
      const setNow = () => {
        const now = new Date()
        const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString()
        input.onChange(field.type === 'date' ? local.slice(0, 10) : now.toISOString())
      }
      return <div className="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input {...a11y} type={field.type === 'datetime' ? 'datetime-local' : 'date'} step={field.type === 'datetime' ? 60 : undefined}
          ref={input.ref} onBlur={input.onBlur} disabled={disabled} value={localValue}
          onChange={event => input.onChange(field.type === 'datetime' ? event.target.value ? new Date(event.target.value).toISOString() : null : event.target.value || null)} />
        <div className="flex items-center gap-1">
          <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={setNow}>{field.type === 'date' ? t('editor.fields.today') : t('editor.fields.now')}</Button>
          {!field.required && <Button type="button" variant="ghost" size="sm" disabled={disabled || !current} onClick={() => input.onChange(null)}>{t('editor.fields.clearDate')}</Button>}
        </div>
      </div>
    }} /> : field.type === 'primitiveList' ? <Controller control={control} name={name} render={({ field: input }) => <PrimitiveListInput value={input.value} itemType={field.itemType!} disabled={disabled}
      inputProps={a11y} onChange={input.onChange} onBlur={input.onBlur} />} /> : field.type === 'tags' ? <Controller control={control} name={name} render={({ field: input }) => <TagListInput value={input.value} disabled={disabled}
      inputProps={a11y} onChange={input.onChange} onBlur={input.onBlur} />} /> : field.type === 'json' ? <Suspense fallback={<Text size="small" role="status" className="p-3 text-ui-fg-subtle">{t('editor.json.editor.loading')}</Text>}>
      <JsonFieldEditor name={name} label={label} disabled={disabled} expanded={insideFieldFocus} inputProps={a11y}
        session={jsonEditorSession.current} onExpand={() => setFocused(true)} />
    </Suspense> : field.type === 'dictionary' || field.type === 'mediaFraming' ? <JsonTextareaEditor name={name} disabled={disabled} inputProps={a11y} />
    : prefix || suffix ? <InputGroup>
      {prefix && <InputGroupAddon>{prefix}</InputGroupAddon>}
      <InputGroupInput {...scalarInputProps} />
      {suffix && <InputGroupAddon align="inline-end">{suffix}</InputGroupAddon>}
    </InputGroup> : <Input {...scalarInputProps} />)
  return field.type === 'richText' && !CustomEditor ? surface : renderInFocus(surface, field.type === 'json')
}

function ContextualSelect({ field, source, client, disabled, modelId, locale, controlId }: {
  field: DashboardField; source: NonNullable<DashboardField['optionSource']>; client: DashboardClient
  disabled: boolean; modelId: string; locale: string | undefined; controlId: string
}) {
  const { t } = useTranslation('dashboard')
  const { control } = useFormContext<FieldValues>()
  const { field: input, fieldState } = useController({ name: field.name, control })
  const paths = useMemo(() => source.dependsOn.map(key => key.startsWith('$root.') ? key.slice(6)
    : [...field.name.split('.').slice(0, -1), key].join('.')), [field.name, source])
  const values = useWatch({ control, name: paths })
  const ruleTrace = use(EditorRuleTrace)
  const rowIdentity = useRowIdentity(field.name)
  const requestKey = JSON.stringify([locale, values, field.path, rowIdentity])
  const request = useRef({ key: requestKey, fieldPath: field.path, rowIdentity: rowIdentity as string | undefined, generation: 0 })
  request.current = advanceOptionRequest(request.current, requestKey, field.path, rowIdentity)
  const generation = request.current.generation
  const ready = values.every(value => typeof value === 'boolean' || typeof value === 'number' ||
    typeof value === 'string' && value.length > 0)
  const [active, activate] = useState(false)
  const session = useQueryClient().getQueryData<DashboardBootstrap>(bootstrapKey)
  const choices = useQuery({
    queryKey: ['dashboard', 'field-options', session?.sessionRow, session?.accessScope, modelId, source.path, locale, values, rowIdentity],
    queryFn: async ({ signal }) => {
      const observation = { path: field.path.replace(/\.\d+(?=\.|$)/g, '.[]'), kind: 'options' as const, owner: modelId,
        rule: source.path, dependencies: source.dependsOn, ...(rowIdentity ? { rowIdentity } : {}) }
      ruleTrace?.record({ ...observation, result: 'pending' })
      try {
        const result = await client.fieldOptions(modelId, source.path, values, locale, signal)
        const discarded = signal.aborted || !isCurrentOptionRequest(request.current, generation, field.path, rowIdentity)
        ruleTrace?.record({ ...observation, result: discarded ? 'discarded:stale' : 'accepted' })
        return result
      } catch (error) {
        ruleTrace?.record({ ...observation, result: signal.aborted || !isCurrentOptionRequest(request.current, generation, field.path, rowIdentity) ? 'discarded:stale' : 'failed' })
        throw error
      }
    },
    enabled: active && ready && !disabled, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  })
  const items = choices.data ?? []
  const multiple = field.type === 'multiSelect' || field.type === 'checkboxGroup'
  const selections: string[] = multiple && Array.isArray(input.value) ? input.value : []
  const current = items.find(option => option.value === input.value)
  const selected = current ?? (typeof input.value === 'string' && input.value ? { label: input.value, value: input.value } : null)
  return <div className="grid gap-1">
    <Combobox.Root items={multiple ? items.filter(option => !selections.includes(option.value)) : items} value={selected} disabled={disabled || !ready}
      onOpenChange={open => { if (open) activate(true) }}
      itemToStringLabel={option => option.label} itemToStringValue={option => option.value}
      isItemEqualToValue={(option, value) => option.value === value.value}
      filter={(option, query) => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())}
      onValueChange={option => {
        if (!multiple) input.onChange(option?.value ?? null)
        else if (option && !selections.includes(option.value)) input.onChange([...selections, option.value])
      }}>
      <Combobox.Trigger id={controlId} data-editorial-control ref={input.ref} onBlur={input.onBlur}
        aria-invalid={fieldState.invalid} aria-labelledby={controlId + '-label'}>
        {selected?.label ?? t('editor.fields.selectPlaceholder')}
      </Combobox.Trigger>
      <Combobox.Content>
        <Combobox.Input aria-label={t('editor.fields.searchOptions')} />
        <Combobox.Empty>{choices.isFetching ? t('editor.fields.loadingContent') : t('editor.fields.noMatchingOptions')}</Combobox.Empty>
        <Combobox.List><Combobox.Collection>{option => <Combobox.Item key={option.value} value={option}>{option.label}</Combobox.Item>}</Combobox.Collection></Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
    {selections.map(value => {
      const match = items.find(item => item.value === value)
      return <div key={value} className="flex items-center gap-2">
        <Text size="small">{match?.label ?? value}</Text>
        {(!ready || choices.isSuccess && !match) && <Text role="status" size="small">{t('editor.fields.staleOption')}</Text>}
        <Button type="button" disabled={disabled} onClick={() => input.onChange(selections.filter(item => item !== value))}>
          {t('editor.fields.clearDate')} {match?.label ?? value}
        </Button>
      </div>
    })}
    {choices.isError && <Button type="button" disabled={disabled || !ready} onClick={() => void choices.refetch()}>{t('editor.fields.retryOptions')}</Button>}
    {selected && (!ready || choices.isSuccess && !current) && <Text role="status" size="small">{t('editor.fields.staleOption')}</Text>}
    {selected && !field.required && <Button type="button" disabled={disabled} onClick={() => input.onChange(null)}>{t('editor.fields.clearDate')}</Button>}
  </div>
}

function FieldMetadata({ field, value }: { field: DashboardField; value: unknown }) {
  const { t } = useTranslation('dashboard')
  const characters = typeof value === 'string' ? value.length : 0
  const editorial = useContext(EditorialFields)
  const count = field.minLength !== undefined || field.maxLength !== undefined
  const preview = field.defaultValue !== undefined && (!editorial || editorial.stored(field.name) === undefined)
  return <>
    {count && <Text size="xsmall" className="text-ui-fg-subtle">
      {field.maxLength === undefined ? t('editor.fields.characters', { count: characters })
        : t('editor.fields.characterLimit', { count: characters, limit: field.maxLength })}
      {field.minLength !== undefined && <span className="ms-2">{t('editor.fields.minimumLength', { count: field.minLength })}</span>}
    </Text>}
    {preview && (value === undefined || (value !== null && stable(value) === stable(field.defaultValue))) && <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle">
      {t('editor.fields.defaultValue', { value: typeof field.defaultValue === 'string' ? field.defaultValue || t('editor.fields.emptyText') : JSON.stringify(field.defaultValue) })}
    </Text>}
  </>
}

function resolveConditionPath(fieldName: string, reference: string): string {
  if (reference.startsWith('$root.')) return reference.slice('$root.'.length)
  const parent = fieldName.includes('.') ? fieldName.slice(0, fieldName.lastIndexOf('.')) : ''
  return parent ? `${parent}.${reference}` : reference
}

function JsonTextareaEditor({ name, disabled, inputProps }: {
  name: Path<FieldValues>
  disabled: boolean
  inputProps: Pick<ComponentProps<typeof Textarea>, 'id' | 'aria-invalid' | 'aria-required' | 'aria-describedby'>
}) {
  const { control, getFieldState, setError, clearErrors } = useFormContext<FieldValues>()
  const { field } = useController({ control, name })
  const { value } = field
  const emitted = useRef(value)
  const [text, setText] = useState(() => value === undefined ? '' : JSON.stringify(value, null, 2))
  useEffect(() => {
    if (stable(value) !== stable(emitted.current)) {
      emitted.current = value
      setText(value === undefined ? '' : JSON.stringify(value, null, 2))
    }
  }, [value])

  return <Textarea {...inputProps} ref={field.ref} onBlur={field.onBlur} className="min-h-40 font-mono" disabled={disabled}
    value={text} onChange={event => {
      const next = event.target.value
      setText(next)
      let parsed: unknown
      try {
        parsed = JSON.parse(next)
      } catch {
        setError(name, { type: 'parse' })
        return
      }
      emitted.current = parsed
      if (getFieldState(name).error?.type === 'parse') clearErrors(name)
      field.onChange(parsed)
    }} />
}

function ArrayEditor({ field, disabled, modelId, client, locale, localeMetadata, onFieldHistory, showOptional, headerStatus, actions, comments, renderSurface }: {
  field: DashboardField; disabled: boolean; modelId: string; client: DashboardClient; locale?: string | undefined
  localeMetadata?: DashboardBootstrap['localeMetadata']
  onFieldHistory?: ((path: string, localized: boolean, locale?: string, identity?: readonly string[]) => void) | undefined
  showOptional: boolean; headerStatus?: ReactNode; actions: ComponentProps<typeof FieldActions>; comments?: FieldComments | undefined
  renderSurface(surface: ReactNode, wide?: boolean): ReactNode
}) {
  const { defaultUsage, AssetPicker, GalleryItem, asUsage } = useModelContributions('media')
  const { t, i18n } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  type Rows = EditorData[]
  type Edit = { before: Rows; after: Rows; partner?: { path: string; before: Rows; after: Rows } }
  const { control, getValues, getFieldState, register, setValue } = useFormContext<FieldValues>()
  const editorial = useContext(EditorialFields)
  const galleries = useContext(GalleryFields)
  const attachment = galleryAttachment(field)
  const section = useRef<HTMLElement>(null)
  const addMediaTrigger = useRef<HTMLButtonElement>(null)
  const [mediaPicker, setMediaPicker] = useState<{ epoch: number; files?: readonly File[] }>()
  const prompt = useDashboardPrompt()
  const features = useRichTextFeatures()
  const loadFeatures = useRichTextFeatureLoader()
  const name = field.name as Path<FieldValues>
  const { errors } = useFormState({ control, name })
  const array = useFieldArray({ control, name, keyName: 'rhfKey' })
  const galleryRows = useWatch({ control, name, disabled: !attachment }) as EditorData[] | undefined
  const { selected: selection, toggle: selectItem, clear: clearSelection } = useListSelection()
  const [inserting, setInserting] = useState(false)
  const [insertionIndex, setInsertionIndex] = useState<number>()
  const [search, setSearch] = useState('')
  const insertionResults = useRef<HTMLDivElement>(null)
  const [listAction, setListAction] = useState<'duplicate' | 'paste' | 'remove'>()
  const busy = listAction !== undefined
  const [focusedItem, setFocusedItem] = useState<string>()
  const itemActionButtons = useRef(new Map<string, HTMLButtonElement>())
  const focusReturn = useRef<HTMLButtonElement | null>(null)
  const insideFieldFocus = useContext(FieldFocusContext)
  const latest = useRef({ disabled, epoch: 0 })
  const operation = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const blocks = new Map((field.blocks ?? []).map(block => [block.id, block]))
  const ids = array.fields.map(item => item.rhfKey)
  const label = field.label ?? humanize(field.name)
  const epoch = editorial?.historyEpoch() ?? 0
  const history = useListHistory<Edit>(epoch)
  latest.current = { disabled, epoch }
  const selected = ids.flatMap((id, index) => selection.has(id) ? [index] : [])
  const currentRows = (): Rows => getValues(name) as Rows ?? []
  const displayedRows = attachment ? galleryRows ?? currentRows() : currentRows()
  const summaryFields = attachment ? [] : ids.flatMap((_, index) => {
    const row = currentRows()[index]
    const itemFields = blocks.get(String(row?.type))?.fields ?? field.fields ?? []
    const summary = itemFields.find(child => child.type === 'text' && ['title', 'name', 'heading'].includes(child.name))
      ?? itemFields.find(child => child.type === 'text')
    return summary ? [`${name}.${index}.${summary.name}` as Path<FieldValues>] : []
  })
  useWatch({ control, name: summaryFields, disabled: summaryFields.length === 0 })
  const canInsert = (count: number) => field.maxRows === undefined || ids.length + count <= field.maxRows
  const canRemove = (count: number) => field.minRows === undefined || ids.length - count >= field.minRows
  const hasInvalidInput = () => hasUnparsedField({ field: getFieldState(name).error })
  const remember = (before: Rows, after: Rows, partner?: Edit['partner']) => {
    history.remember(structuredClone({ before, after, ...(partner ? { partner } : {}) }))
  }
  const remap = (rows: Rows): Rows => {
    const next = structuredClone(rows)
    visitStructureRows([field], { [field.name]: next }, row => {
      if (typeof row.id === 'string') row.id = editorial?.rowId(row.id) ?? row.id
    })
    return next
  }
  const travel = (direction: 'undo' | 'redo') => {
    if (disabled || busy || hasInvalidInput()) return
    history.travel(direction, action => {
      const from = remap(direction === 'undo' ? action.after : action.before)
      const to = remap(direction === 'undo' ? action.before : action.after)
      const partner = action.partner && galleries?.current.get(action.partner.path)?.()
      if (stable(currentRows()) !== stable(from) || action.partner && (
        !partner?.available() || stable(partner.rows()) !== stable(remap(direction === 'undo' ? action.partner.after : action.partner.before))
      )) {
        dashboardToast.info(uiMessage('editor.fields.array.historyReset'))
        return false
      }
      array.replace(to)
      if (partner && action.partner) partner.replace(remap(direction === 'undo' ? action.partner.before : action.partner.after))
      clearSelection()
      return true
    })
  }
  const add = (blockId?: string, at?: number) => {
    if (disabled || busy || !canInsert(1)) return
    const before = currentRows()
    const item: EditorData = { id: `new:${crypto.randomUUID()}`, ...(blockId ? { type: blockId } : {}) }
    for (const child of (blockId ? blocks.get(blockId)?.fields : field.fields) ?? []) {
      if (!field.localized && child.type === 'checkbox') item[child.name] = child.defaultValue ?? false
    }
    const offset = Math.max(0, Math.min(before.length, at ?? insertionIndex ?? before.length))
    const next = [...before.slice(0, offset), item, ...before.slice(offset)]
    remember(before, next)
    if (offset === before.length) array.append(item)
    else array.insert(offset, item, { shouldFocus: true })
    setInserting(false)
    setInsertionIndex(undefined)
  }
  const insertAt = (offset: number) => {
    if (disabled || busy || hasInvalidInput() || !canInsert(1)) return
    if (field.type === 'blocks') {
      setInsertionIndex(offset)
      setSearch('')
      setInserting(true)
    } else add(undefined, offset)
  }
  const reorder = (next: string[]) => {
    if (disabled || operation.current || hasInvalidInput() || next.length !== ids.length ||
        new Set(next).size !== ids.length || next.some(id => !ids.includes(id))) return
    const before = currentRows()
    if (next.every((id, index) => id === ids[index])) return
    remember(before, next.map(id => before[ids.indexOf(id)]!))
    const working = [...ids]
    next.forEach((id, targetIndex) => {
      const currentIndex = working.indexOf(id)
      if (currentIndex < 0 || currentIndex === targetIndex) return
      array.move(currentIndex, targetIndex)
      const [moved] = working.splice(currentIndex, 1)
      if (moved !== undefined) working.splice(targetIndex, 0, moved)
    })
  }
  const moveSelection = (direction: -1 | 1) => reorder(moveListSelection(ids, selection, direction))
  const restoreItemFocus = (index: number) => requestAnimationFrame(() => {
    const items = section.current?.querySelectorAll<HTMLButtonElement>(':scope > ul > li > [data-editorial-item] > div [data-list-item-action]')
    const next = items?.[Math.min(index, items.length - 1)] ?? addMediaTrigger.current
    next?.focus({ preventScroll: true })
  })
  const focusAdd = () => requestAnimationFrame(() => {
    const add = addMediaTrigger.current
    const target = add && !add.disabled ? add : section.current?.querySelector<HTMLButtonElement>('[data-list-item-action]')
    target?.focus({ preventScroll: true })
  })
  const scope = editorial?.workspace ? field.name.split('.').slice(0, field.localized ? 2 : 1).join('.')
    : field.localized ? 'localized' : 'shared'
  const stablePath = !field.name.split('.').some(segment => /^\d+$/.test(segment))
  const transferable = Boolean(attachment && stablePath)
  const gallery = useRef<GalleryField | undefined>(undefined)
  if (attachment && stablePath) gallery.current = {
    label, child: attachment, scope, rows: currentRows, replace: rows => array.replace(rows),
    append: row => array.append(row, { shouldFocus: false }),
    available: () => !latest.current.disabled && !operation.current && !hasInvalidInput() && Boolean(section.current),
    accepts: rows => field.maxRows === undefined || rows.length <= field.maxRows,
    focus: focusAdd,
  }
  else gallery.current = undefined
  useEffect(() => {
    if (!galleries || !transferable) return
    const entry = () => gallery.current!
    galleries.current.set(name, entry)
    return () => { if (galleries.current.get(name) === entry) galleries.current.delete(name) }
  }, [galleries, name, transferable])

  const canTransfer = (target: GalleryField, row: EditorData | undefined) => Boolean(
    gallery.current?.available() && target.available() && target.scope === scope && canRemove(1) &&
    attachment && target.child.relationTo === attachment.relationTo &&
    typeof row?.id === 'string' && /^itm_[0-9a-hjkmnp-tv-z]{26}$/.test(row.id) &&
    asUsage(row[attachment.name])?.model === attachment.relationTo &&
    target.accepts([...target.rows(), row]) && !target.rows().some(item => item.id === row.id)
  )
  const destinations = (index: number) => [...(galleries?.current ?? [])].flatMap(([path, get]) => {
    const target = get()
    return path !== name && target && canTransfer(target, currentRows()[index]) ? [{ path, label: target.label }] : []
  })
  const transfer = (id: string, path: string) => {
    const target = galleries?.current.get(path)?.()
    const index = ids.indexOf(id)
    const before = currentRows()
    const row = before[index]
    if (!target || !row || !attachment || path === name || !canTransfer(target, row)) {
      dashboardToast.error(uiMessage('media.gallery.moveUnavailable'))
      return
    }
    const targetBefore = target.rows()
    const movedRow = { id: row.id, [target.child.name]: row[attachment.name] }
    const targetAfter = [...targetBefore, movedRow]
    const after = before.filter((_, position) => position !== index)
    // Both writes enter the same save scope before the form's save queue can consume a snapshot.
    remember(before, after, { path, before: targetBefore, after: targetAfter })
    array.remove(index)
    target.append(movedRow)
    selectItem(id, false)
    if (section.current?.closest('[role="dialog"]')) focusAdd()
    else target.focus()
  }
  const appendMedia = (choices: readonly AssetChoice[]) => {
    setMediaPicker(undefined)
    if (!attachment || !mediaPicker || mediaPicker.epoch !== epoch || disabled || operation.current || hasInvalidInput()) return
    const before = currentRows()
    if (!choices.length) return
    if (!canInsert(choices.length) || choices.some(choice => choice.model !== attachment.relationTo)) {
      dashboardToast.error(uiMessage('editor.fields.array.pasteLimit'))
      return
    }
    const added = choices.map(choice => ({ id: `new:${crypto.randomUUID()}`, [attachment.name]: defaultUsage(choice) }))
    remember(before, [...before, ...added])
    array.append(added, { shouldFocus: false })
  }
  const changeAttachment = (id: string, original: AssetUsage | undefined, usage: AssetUsage) => {
    const index = ids.indexOf(id)
    const before = currentRows()
    const row = before[index]
    if (!attachment || !row || disabled || operation.current || hasInvalidInput() ||
        usage.model !== attachment.relationTo || !equalContent(asUsage(row[attachment.name]), original)) {
      dashboardToast.error(uiMessage('editor.fields.array.targetChanged'))
      return
    }
    const next = { ...row, [attachment.name]: usage }
    remember(before, before.map((item, position) => position === index ? next : item))
    // Updating the leaf retains the row's React Hook Form identity and its menu opener.
    setValue(`${name}.${index}.${attachment.name}`, usage, { shouldDirty: true, shouldValidate: true })
  }
  const copy = (indexes: number[]) => {
    void copyEditorialValue(field, currentRows().filter((_, index) => indexes.includes(index)), field.localized ? locale : undefined)
      .then(() => dashboardToast.success(uiMessage('editor.fields.array.copied'))).catch(error => dashboardToast.error(error instanceof EditorialClipboardError ? uiMessage(`editor.document.clipboard.${error.reason}`) : uiMessage('editor.fields.array.copyFailed')))
  }
  const changeItems = async (action: 'duplicate' | 'paste' | 'remove', indexes: number[], placement: 'before' | 'after' = 'after') => {
    if (disabled || operation.current || hasInvalidInput()) return
    if (action === 'remove' && !canRemove(indexes.length)) return
    operation.current = true
    setListAction(action)
    const before = structuredClone(currentRows())
    const options = { features, loadFeatures, append: true }
    try {
      if (action === 'remove') {
        if (indexes.length > 1 && !await prompt(t => ({
          title: attachment ? t('media.gallery.removeSelected') : t('editor.fields.array.deleteTitle', { count: indexes.length }),
          description: t(attachment ? 'media.gallery.removeDescription' : 'editor.fields.array.deleteDescription'),
          confirmText: t(attachment ? 'media.gallery.removeSelected' : 'editor.fields.array.deleteAction'),
          confirmIcon: attachment ? icons.action.remove : icons.action.delete,
          cancelText: t('common.actions.cancel'), variant: attachment ? 'confirmation' : 'danger',
        }))) return
        if (!mounted.current || latest.current.disabled || latest.current.epoch !== epoch || stable(remap(before)) !== stable(currentRows())) return
        remember(currentRows(), currentRows().filter((_, index) => !indexes.includes(index)))
        array.remove(indexes)
        clearSelection()
        restoreItemFocus(indexes[0] ?? 0)
        return
      }
      const copiedItems = action === 'duplicate'
        ? await duplicateEditorialItems(field, before.filter((_, index) => indexes.includes(index)), options)
        : await pasteEditorialValue(field, field.localized ? locale : undefined, options)
      const items = withTemporaryStructureIds(field, copiedItems) as unknown[]
      if (!Array.isArray(items) || !items.length || !canInsert(items.length)) { dashboardToast.error(uiMessage('editor.fields.array.pasteLimit')); return }
      if (!mounted.current || latest.current.disabled || latest.current.epoch !== epoch || stable(remap(before)) !== stable(currentRows())) { dashboardToast.error(uiMessage('editor.fields.array.targetChanged')); return }
      const offset = indexes.length ? placement === 'before' ? Math.min(...indexes) : Math.max(...indexes) + 1 : before.length
      const rows = currentRows()
      remember(rows, [...rows.slice(0, offset), ...items, ...rows.slice(offset)] as Rows)
      array.insert(offset, items as Rows, { shouldFocus: false })
    } catch (error) {
      dashboardToast.error(error instanceof EditorialClipboardError ? uiMessage(`editor.document.clipboard.${error.reason}`) : uiMessage('editor.fields.array.editFailed'))
    } finally { operation.current = false; if (mounted.current) setListAction(undefined) }
  }
  const error = useFieldError(errors, field.name, t)
  const itemCount = field.maxRows === undefined ? t('editor.fields.array.itemCount', { count: ids.length })
    : t('editor.fields.array.itemCountWithMax', { count: ids.length, max: field.maxRows })
  const insertionChoices = [...blocks.values()].filter(block => `${block.label ?? ''} ${block.description ?? ''} ${block.id}`
    .toLocaleLowerCase(i18n.language).includes(search.trim().toLocaleLowerCase(i18n.language)))
  const labelItem = (row: EditorData | undefined, index: number) => {
    const block = blocks.get(String(row?.type))
    if (row && attachment) {
      const alt = asUsage(row[attachment.name])?.alt?.trim()
      if (alt) return alt
    }
    const itemFields = block?.fields ?? field.fields ?? []
    const configured = block?.summary?.flatMap(name => {
      const child = itemFields.find(candidate => candidate.name === name)
      const value = row?.[name]
      return child && value !== undefined && value !== null && value !== '' ? [displayValue(value, t).slice(0, 80)] : []
    }) ?? []
    const title = itemFields.find(child => !child.admin?.condition && child.type === 'text' && ['title', 'name', 'heading'].includes(child.name))
      ?? itemFields.find(child => !child.admin?.condition && child.type === 'text')
    const value = title && row?.[title.name]
    const summary = configured.join(' · ') || (typeof value === 'string' ? value.trim().slice(0, 120) : '')
    if (block) {
      const blockLabel = block.label?.trim() || humanize(block.id)
      return summary ? `${blockLabel} · ${summary}` : blockLabel
    }
    return summary || t('editor.fields.array.itemNumber', { number: index + 1 })
  }
  const sectionId = `field-${field.path}`
  const describedBy = [field.description && `${sectionId}-description`, error && `${sectionId}-error`].filter(Boolean).join(' ') || undefined
  return renderSurface(<section ref={section} id={sectionId} aria-labelledby={`${sectionId}-label`} aria-describedby={describedBy} aria-invalid={error ? true : undefined}
    className="min-w-0 border-t border-ui-border-base"
    onDragOver={attachment ? event => {
      if (event.currentTarget.contains(event.target as Node) && event.dataTransfer.types.includes('Files')) event.preventDefault()
    } : undefined}
    onDrop={attachment ? event => {
      if (!event.currentTarget.contains(event.target as Node) || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      const files = Array.from(event.dataTransfer.files)
      if (disabled || mediaPicker || operation.current || hasInvalidInput() || !files.length) return
      const limit = Math.max(0, Math.min(100, (field.maxRows ?? Infinity) - currentRows().length))
      if (files.length > limit) {
        dashboardToast.error(uiMessage('media.gallery.selectionLimit', { count: limit }))
        return
      }
      addMediaTrigger.current?.focus()
      setMediaPicker({ epoch, files })
    } : undefined}>
    <FieldLayout id={sectionId} label={field.encrypted ? [label, t('editor.fields.encryptedValue')].join(' · ') : label} labelAsText required={field.required} showOptional={showOptional}
      description={field.description} shared={!field.localized} error={error}
      status={<>{headerStatus}<Text as="span" size="xsmall" className="text-ui-fg-subtle">{field.minRows !== undefined ? t('editor.fields.array.minimumItems', { items: itemCount, min: field.minRows }) : itemCount}</Text></>}
      actions={<>
        <FieldActions {...actions} listActions={disabled || busy ? undefined : {
          ...(canInsert(1) ? { paste: () => void changeItems('paste', []) } : {}),
          ...(history.canUndo ? { undo: () => travel('undo') } : {}),
          ...(history.canRedo ? { redo: () => travel('redo') } : {}),
        }} />
        {!disabled && (attachment ? <Button ref={addMediaTrigger} type="button" variant="secondary" size="sm"
          disabled={busy || !canInsert(1)} onClick={() => setMediaPicker({ epoch })}><Icon icon={icons.action.create} />{t('media.gallery.add')}</Button>
          : field.type === 'blocks' ? <Popover open={inserting} onOpenChange={open => { setInserting(open); if (open) setSearch(''); else setInsertionIndex(undefined) }}>
          <Popover.Trigger asChild><Button ref={addMediaTrigger} type="button" variant="secondary" size="sm" disabled={busy || !canInsert(1)}
            onClick={() => setInsertionIndex(undefined)}
            onKeyDown={event => {
              if (event.key === '/' && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); setInserting(true) }
            }}><Icon icon={icons.action.create} />{t('editor.fields.blocks.add')}</Button></Popover.Trigger>
          <Popover.Content>
            <SearchInput autoFocus aria-label={t('editor.fields.blocks.find')} value={search}
              onChange={event => setSearch(event.target.value)} onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter' && insertionChoices.length) { event.preventDefault(); add(insertionChoices[0]!.id) }
                if (event.key === 'ArrowDown') { event.preventDefault(); insertionResults.current?.querySelector<HTMLButtonElement>('[data-block-choice]')?.focus() }
              }} />
            <div ref={insertionResults} className="mt-2 grid max-h-56 gap-1 overflow-auto">{insertionChoices.map(block =>
              <Button key={block.id} type="button" size="sm" variant="ghost" className="justify-start" data-block-choice
                onKeyDown={event => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                  event.preventDefault()
                  const sibling = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling
                  if (sibling instanceof HTMLElement) sibling.focus()
                  else if (event.key === 'ArrowUp') event.currentTarget.parentElement?.parentElement?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
                }}
                onClick={() => add(block.id)}><span className="flex min-w-0 items-center gap-2 text-start"><BlockTypeIcon icon={block.icon} /><span className="grid min-w-0">
                  <span className="wrap-anywhere">{block.label?.trim() || humanize(block.id)}</span>
                  {block.description && <Text size="xsmall" className="text-ui-fg-subtle">{block.description}</Text>}
                </span></span></Button>)}
              {!insertionChoices.length && <Text size="small">{t('editor.fields.blocks.emptySearch')}</Text>}
            </div>
          </Popover.Content>
        </Popover> : <Button ref={addMediaTrigger} type="button" variant="secondary" size="sm" disabled={busy || !canInsert(1)} onClick={() => add()}><Icon icon={icons.action.create} />{t('editor.fields.array.add')}</Button>)}
      </>}>
    {!disabled && selected.length > 0 && <div role="group" aria-label={t('editor.fields.array.selectedActions')} className="flex flex-wrap items-center gap-2 rounded-md border border-ui-border-base p-2">
      <Text size="small">{t('editor.fields.array.selected', { count: selected.length })}</Text>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => copy(selected)}><Icon icon={icons.action.copy} />{t('common.actions.copy')}</Button>
      <Button type="button" size="sm" variant="ghost" loading={listAction === 'duplicate'} disabled={busy || !canInsert(selected.length)} onClick={() => void changeItems('duplicate', selected)}><Icon icon={icons.action.duplicate} />{t('common.actions.duplicate')}</Button>
      <Button type="button" size="sm" variant={attachment ? "ghost" : "destructive"} loading={listAction === 'remove'} disabled={busy || !canRemove(selected.length)} onClick={() => void changeItems('remove', selected)}>{attachment ? <Icon icon={icons.action.remove} /> : <Icon icon={icons.action.delete} />}{t(attachment ? 'media.gallery.removeSelected' : 'common.actions.delete')}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy || !selected.some(index => index > 0 && !selection.has(ids[index - 1]!))} onClick={() => moveSelection(-1)}><Icon icon={icons.control.moveUp} />{t('editor.fields.array.moveUp')}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy || !selected.some(index => index + 1 < ids.length && !selection.has(ids[index + 1]!))} onClick={() => moveSelection(1)}><Icon icon={icons.control.moveDown} />{t('editor.fields.array.moveDown')}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={clearSelection}><Icon icon={icons.action.remove} />{t('editor.fields.array.clearSelection')}</Button>
    </div>}
    {ids.length ? <ReorderableList grid={Boolean(attachment)} label={t('editor.fields.array.reorderList', { field: label })} showHandles={!disabled && !busy && ids.length > 1}
      items={ids.map((id, index) => ({ id, label: labelItem(displayedRows[index], index) }))} onReorder={reorder} renderItem={(id, index, grip) => {
      const fieldIndex = ids.indexOf(id)
      const current = displayedRows[fieldIndex]
      if (!current) return null
      const block = blocks.get(String(current.type))
      const children = block?.fields ?? field.fields ?? []
      const itemLabel = labelItem(current, index)
      const itemHasError = hasValidationError(valueAt(errors, `${field.name}.${fieldIndex}`))
      const path = editorial ? editorialPath(`${field.name}.${fieldIndex}`, editorial.workspace, getValues) : []
      const key = editorial ? editorialItemIdentity(field.localized, locale, path, attachment?.name) : undefined
      const mediaUsage = attachment?.relationTo ? asUsage(current[attachment.name]) : undefined
      if (attachment?.relationTo) return <div data-editorial-item data-editorial-field={key} data-editorial-label={itemLabel}
        data-editorial-media-model={mediaUsage?.model} data-editorial-media-id={mediaUsage?.assetId}
        data-editorial-poster-model={mediaUsage?.poster?.model} data-editorial-poster-id={mediaUsage?.poster?.assetId}
        tabIndex={key ? -1 : undefined}>
        <GalleryItem client={client} collection={attachment.relationTo} visualOnly usage={mediaUsage}
          fallbackLabel={itemLabel} grip={grip} index={fieldIndex} total={ids.length} disabled={disabled} busy={busy}
          selected={selection.has(id)} canRemove={canRemove(1)} onSelect={checked => selectItem(id, checked)}
          onMove={position => reorder(moveListItem(ids, fieldIndex, position))}
          onReplace={(original, next) => changeAttachment(id, original, next)}
          onRemove={() => void changeItems('remove', [fieldIndex])}
          onCopy={!disabled && editorial ? () => copy([fieldIndex]) : undefined}
          onDuplicate={!disabled && editorial && canInsert(1) ? () => void changeItems('duplicate', [fieldIndex]) : undefined}
          onCopyLink={key && path.every(part => part && !part.startsWith('@new:')) ? () => {
            void editorial?.link(key).catch(() => dashboardToast.error(uiMessage('editor.fields.array.copyLinkFailed')))
          } : undefined}
          destinations={() => destinations(fieldIndex)} onTransfer={path => transfer(id, path)} />
      </div>
      const blockTypeControl = field.type === 'blocks' && <Select size="small" value={String(current.type ?? '')} disabled={disabled || busy} onValueChange={type => {
        if (type === current.type || hasInvalidInput()) return
        const target = blocks.get(type)
        if (!target) return
        const next: EditorData = { id: current.id, type }
        if (!field.localized) for (const child of target.fields) next[child.name] = child.defaultValue ?? (child.type === 'checkbox' ? false : '')
        const before = currentRows()
        remember(before, before.map((row, i) => i === fieldIndex ? next : row))
        array.update(fieldIndex, next)
      }}><Select.Trigger aria-label={t('editor.fields.blocks.type')}><Select.Value /></Select.Trigger><Select.Content>
        {[...blocks.values()].map(item => <Select.Item key={item.id} value={item.id}><span className="flex items-center gap-2"><BlockTypeIcon icon={item.icon} />{item.label?.trim() || humanize(item.id)}</span></Select.Item>)}
      </Select.Content></Select>
      // ReorderableList keys the row by RHF identity. Keep slug mode with that row
      // while its controller subscribes to the new indexed path.
      const childKey = (child: DashboardField) => JSON.stringify([block?.id, child.name.slice(child.name.lastIndexOf('.') + 1)])
      const itemEditor = <>
        <input type="hidden" {...register(`${field.name}.${fieldIndex}.id`)} />
        {blockTypeControl}
        {renderAdminFields(children.map(child => ({ ...child, name: `${field.name}.${fieldIndex}.${child.name}`, path: `${field.path}.${fieldIndex}.${child.name}` })), child => <FieldRenderer key={child.type === 'slug' ? childKey(child) : child.path}
          field={child}
          historyPath={children.find(original => original.name === child.name.slice(child.name.lastIndexOf('.') + 1))?.path ?? child.path}
          disabled={disabled} modelId={modelId} client={client} locale={locale} localeMetadata={localeMetadata} onFieldHistory={onFieldHistory} comments={comments} />, 'h4', childKey)}
      </>
      const focused = focusedItem === id
      return <>
      <div data-editorial-item data-editorial-field={key} data-editorial-label={itemLabel} data-editorial-search={block?.id}
        tabIndex={key ? -1 : undefined} className="relative min-w-0 border-t border-ui-border-base">
        {!disabled && <div className="absolute end-0 top-1 flex items-center gap-1">
          {grip}
          {editorial && <Checkbox aria-label={t('editor.fields.array.selectItem', { item: itemLabel })} checked={selection.has(id)}
            onCheckedChange={checked => selectItem(id, checked === true)} />}
          <DropdownMenu>
            <DropdownMenu.Trigger asChild><IconButton ref={button => {
              if (button) itemActionButtons.current.set(id, button)
              else itemActionButtons.current.delete(id)
            }} type="button" size="small" variant="ghost" data-list-item-action aria-label={t('editor.fields.array.itemActions', { item: itemLabel })}><Icon icon={icons.control.menu} /></IconButton></DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" className={editorialMenuDensity}>
              {!insideFieldFocus && <DropdownMenu.Item onSelect={() => {
                focusReturn.current = itemActionButtons.current.get(id) ?? null
                setFocusedItem(id)
              }}><Icon icon={icons.control.expand} />{t('editor.fields.array.focusItem')}</DropdownMenu.Item>}
              {!attachment && <>
                <DropdownMenu.Item disabled={busy || !canInsert(1)} onSelect={() => insertAt(fieldIndex)}><Icon icon={icons.action.insertBefore} />{t('editor.fields.array.insertBefore')}</DropdownMenu.Item>
                <DropdownMenu.Item disabled={busy || !canInsert(1)} onSelect={() => insertAt(fieldIndex + 1)}><Icon icon={icons.action.insertAfter} />{t('editor.fields.array.insertAfter')}</DropdownMenu.Item>
              </>}
              {editorial && key && path.every(part => part && !part.startsWith('@new:')) && <DropdownMenu.Item onSelect={() => {
                void editorial.link(key).catch(() => dashboardToast.error(uiMessage('editor.fields.array.copyLinkFailed')))
              }}><Icon icon={icons.action.copyLink} />{t('editor.fields.array.copyLink')}</DropdownMenu.Item>}
              <DropdownMenu.Item onSelect={() => copy([fieldIndex])}><Icon icon={icons.action.copy} />{t('editor.fields.array.copy')}</DropdownMenu.Item>
              <DropdownMenu.Item disabled={busy || !canInsert(1)} onSelect={() => void changeItems('paste', [fieldIndex], 'before')}><Icon icon={icons.action.paste} />{t('editor.fields.array.pasteBefore')}</DropdownMenu.Item>
              <DropdownMenu.Item disabled={busy || !canInsert(1)} onSelect={() => void changeItems('paste', [fieldIndex], 'after')}><Icon icon={icons.action.paste} />{t('editor.fields.array.pasteAfter')}</DropdownMenu.Item>
              <DropdownMenu.Item disabled={busy || !canInsert(1)} onSelect={() => void changeItems('duplicate', [fieldIndex])}><Icon icon={icons.action.duplicate} />{t('editor.fields.array.duplicate')}</DropdownMenu.Item>
              <DropdownMenu.Separator />
              {ids.length > 1 && <>
                <DropdownMenu.Group>
                  <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.fields.array.organization')}</DropdownMenu.Label>
                  <ListMoveItems index={fieldIndex} total={ids.length} disabled={busy} onMove={position => reorder(moveListItem(ids, fieldIndex, position))} />
                </DropdownMenu.Group>
                <DropdownMenu.Separator />
              </>}
              <DropdownMenu.Group>
                <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.menus.removal')}</DropdownMenu.Label>
                <DropdownMenu.Item className={attachment ? undefined : "text-ui-fg-error"} disabled={busy || !canRemove(1)} onSelect={() => void changeItems('remove', [fieldIndex])}>{attachment ? <Icon icon={icons.action.remove} /> : <Icon icon={icons.action.delete} />}{t('editor.fields.array.remove')}</DropdownMenu.Item>
              </DropdownMenu.Group>
            </DropdownMenu.Content>
          </DropdownMenu>
        </div>}
        <details open data-editorial-section className="group/block-field">
          <summary data-editorial-control className={clx("flex min-h-8 cursor-pointer list-none items-center py-1.5 txt-small wrap-anywhere [&::-webkit-details-marker]:hidden", !disabled && "pe-28")}>
            <span className="flex min-w-0 items-center gap-2"><Icon icon={icons.control.right} className="shrink-0 group-open/block-field:rotate-90" />
              <BlockTypeIcon icon={block?.icon} /><span className="min-w-0 wrap-anywhere">{itemLabel}</span>
              {itemHasError && <Badge className="shrink-0" aria-label={t('editor.document.outline.hasError')}>!</Badge>}
            </span>
          </summary>
          {!focused && <div className="grid min-w-0 gap-1 border-s border-ui-border-base ps-3">{itemEditor}</div>}
        </details>
      </div>
      {focused && <FieldFocusModal label={itemLabel} readOnly={disabled} wide={children.length > 2 || children.some(child => ['array', 'blocks', 'richText'].includes(child.type))}
        canClose={() => !hasUnparsedField({ field: getFieldState(`${field.name}.${fieldIndex}`).error })}
        onClose={() => setFocusedItem(undefined)} restoreFocus={() => {
          if (focusReturn.current?.isConnected) focusReturn.current.focus({ preventScroll: true })
        }}><div className="grid min-w-0 gap-3">{itemEditor}</div></FieldFocusModal>}
      </>
    }} /> : <Text size="small" className="text-ui-fg-subtle">{t(attachment ? 'media.gallery.empty' : 'editor.fields.array.empty')}</Text>}
    {mediaPicker && !disabled && attachment?.relationTo && <AssetPicker client={client} mode="multiple" collections={[attachment.relationTo]} kinds={['image', 'video']}
      maxSelection={Math.min(100, Math.max(0, (field.maxRows ?? Infinity) - ids.length))}
      droppedFiles={mediaPicker.files} onClose={() => setMediaPicker(undefined)} onSelect={appendMedia} />}
    </FieldLayout>
  </section>, Boolean(attachment))
}

function NativeUserReferenceEditor({ field, client, modelId, disabled, describedBy, invalid, renderSurface }: {
  field: DashboardField; client: DashboardClient; modelId: string; disabled: boolean
  describedBy?: string | undefined; invalid?: boolean | undefined
  renderSurface(content: ReactNode, wide: boolean): ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const { control } = useFormContext<FieldValues>()
  const { field: input } = useController({ control, name: field.name })
  const [query, setQuery] = useState('')
  const options = useQuery({
    queryKey: ['dashboard', 'identity-directory', query],
    queryFn: ({ signal }) => client.lookupActiveIdentities(modelId, field.path, query, signal),
    staleTime: 30_000,
  })
  const selected = options.data?.find(option => option.id === input.value)
  return renderSurface(<div className="flex min-w-0 items-center gap-2">
    <Combobox.Root items={options.data ?? []} value={selected ?? null} disabled={disabled}
      itemToStringLabel={option => option.name} itemToStringValue={option => option.id}
      isItemEqualToValue={(option, value) => option.id === value.id}
      onInputValueChange={setQuery} onValueChange={option => input.onChange(option?.id ?? null)}>
      <Combobox.Trigger aria-describedby={describedBy} aria-invalid={invalid} ref={input.ref} onBlur={input.onBlur}
        className="min-w-0" aria-label={field.label ?? field.name}>
        <span className={selected ? 'truncate' : 'truncate text-ui-fg-subtle'}>
          {selected?.name ?? (typeof input.value === 'string' ? input.value : t('editor.fields.selectPlaceholder'))}
        </span>
      </Combobox.Trigger>
      <Combobox.Content>
        <Combobox.Input aria-label={t('editor.fields.searchOptions')} />
        <Combobox.Empty>{options.isPending ? t('common.status.loading') : t('editor.fields.noMatchingOptions')}</Combobox.Empty>
        <Combobox.List><Combobox.Collection>{option =>
          <Combobox.Item key={option.id} value={option}>{option.name}</Combobox.Item>
        }</Combobox.Collection></Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
    {!field.required && <Button type="button" size="sm" variant="ghost" disabled={disabled || input.value == null}
      onClick={() => input.onChange(null)}>{t('editor.fields.clearDate')}</Button>}
  </div>, false)
}

function RelationshipEditor({ field, client, locale, disabled, describedBy, invalid, renderSurface }: {
  field: DashboardField; client: DashboardClient; locale?: string | undefined; disabled: boolean
  describedBy?: string | undefined
  invalid?: boolean | undefined
  renderSurface(content: ReactNode, wide: boolean): ReactNode
}) {
  const { control, getValues, getFieldState } = useFormContext<FieldValues>()
  const editorial = useContext(EditorialFields)
  const { field: input } = useController({ control, name: field.name })
  const model = field.relationTo
  if (!model) return null
  const filterPath = field.filter ? [...field.name.split('.').slice(0, -1), field.filter.sourceField].join('.') as Path<FieldValues> : undefined
  const filterValue = useWatch({ control, name: filterPath ?? field.name, disabled: !filterPath })
  const filters = field.filter && filterValue !== undefined && filterValue !== null && filterValue !== '' ? { [field.filter.targetField]: String(filterValue) } : undefined
  const canBrowse = !field.filter || filters !== undefined
  const transferScope = field.name.split('.').some(segment => /^\d+$/.test(segment)) ? undefined
    : editorial?.workspace ? field.name.split('.').slice(0, field.localized ? 2 : 1).join('.')
    : field.localized ? 'localized' : 'shared'
  return <RelationshipPicker client={client} model={model} label={field.label ?? model} inputId={`field-${field.path}`} describedBy={describedBy} invalid={invalid}
    locale={locale} multiple={field.hasMany} ordered={field.hasMany} disabled={disabled} value={input.value}
    getCurrent={() => getValues(field.name)} onChange={input.onChange} renderSurface={renderSurface}
    fieldName={field.name} transferScope={transferScope} {...(field.assignment ? { assignment: field.assignment } : {})} canWrite={() => !hasUnparsedField({ field: getFieldState(field.name).error })}
    onCreate={id => input.onChange(id)} filters={filters} canBrowse={canBrowse} />
}

function PolymorphicRelationshipEditor({ field, client, locale, disabled, describedBy, invalid, renderSurface }: {
  field: DashboardField; client: DashboardClient; locale?: string | undefined; disabled: boolean
  describedBy?: string | undefined; invalid?: boolean | undefined
  renderSurface(content: ReactNode, wide: boolean): ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const { control } = useFormContext<FieldValues>()
  const { field: input } = useController({ control, name: field.name })
  const targets = field.targets ?? []
  const stored = Array.isArray(input.value) ? input.value.filter(value => value && typeof value === 'object' && typeof value.model === 'string' && typeof value.id === 'string') as { model: string; id: string }[]
    : input.value && typeof input.value === 'object' && typeof input.value.model === 'string' && typeof input.value.id === 'string' ? [input.value as { model: string; id: string }] : []
  const [selectedModel, setSelectedModel] = useState(stored[0]?.model && targets.includes(stored[0].model) ? stored[0].model : targets[0] ?? '')
  const selectedIds = stored.filter(reference => reference.model === selectedModel).map(reference => reference.id)
  const transferScope = field.name.split('.').some(segment => /^\d+$/.test(segment)) ? undefined
    : field.localized ? 'localized' : 'shared'
  return renderSurface(<div className="grid min-w-0 gap-2">
    <Select value={selectedModel} onValueChange={setSelectedModel} disabled={disabled}>
      <Select.Trigger aria-label={t('editor.relationships.link.collection')} aria-describedby={describedBy} aria-invalid={invalid}><Select.Value /></Select.Trigger>
      <Select.Content>{targets.map(target => <Select.Item key={target} value={target}>{target}</Select.Item>)}</Select.Content>
    </Select>
    {selectedModel && <RelationshipPicker client={client} model={selectedModel} label={field.label ?? selectedModel} inputId={`field-${field.path}`} describedBy={describedBy} invalid={invalid}
      locale={locale} multiple={field.hasMany} ordered={field.hasMany} disabled={disabled} value={field.hasMany ? selectedIds : selectedIds[0] ?? null}
      onChange={value => {
        const ids = Array.isArray(value) ? value : value ? [value] : []
        if (field.hasMany) input.onChange([...stored.filter(reference => reference.model !== selectedModel), ...ids.map(id => ({ model: selectedModel, id }))])
        else input.onChange(ids[0] ? { model: selectedModel, id: ids[0] } : null)
      }}
      fieldName={field.name} transferScope={transferScope} />}
  </div>, false)
}

const FieldFailures = createContext<ReadonlyMap<string, FieldIssue | DashboardRequestError>>(new Map())

function revealInvalidField(path: string, setFocus: (path: Path<FieldValues>) => void, block: ScrollLogicalPosition, root?: HTMLElement | null) {
  const selectorValue = CSS.escape(path)
  const editorialField = root?.querySelector<HTMLElement>(`[data-editorial-form-path="${selectorValue}"]`)
  if (editorialField && revealEditorialField(editorialField, block)) return
  const control = [...(root?.querySelectorAll<HTMLElement>(`[name="${selectorValue}"]`) ?? [])]
    .find(candidate => !(candidate instanceof HTMLInputElement && candidate.type === 'hidden'))
  if (control) {
    for (let ancestor = control.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
    }
    control.scrollIntoView({ block })
    control.focus({ preventScroll: true })
    return
  }
  const fieldId = `field-${path}`
  const field = root ? root.querySelector<HTMLElement>(`[id="${CSS.escape(fieldId)}"]`) : document.getElementById(fieldId)
  if (field && revealEditorialField(field, block)) return
  setFocus(path)
}

function useFieldError(errors: FieldValues, name: string, t: TFunction<'dashboard'>): string | undefined {
  const failures = useContext(FieldFailures)
  const found = valueAt(errors, name)
  if (!isRecord(found) || typeof found.type !== 'string') return undefined
  if (found.type === 'parse') return t('validation.invalidJson')
  if (found.type === 'required') return t('validation.required')
  const failure = failures.get(name)
  if (failure instanceof DashboardRequestError) return dashboardErrorMessage(t, failure)
  if (failure) return fieldIssueMessage(t, failure)
  return typeof found.message === 'string' && found.message.trim() ? found.message : t('validation.invalid')
}
function documentData(model: DashboardModel, document: DashboardDocument): EditorData { const result: EditorData = {}; for (const field of model.fields) { if (Object.hasOwn(document, field.name)) result[field.name] = document[field.name]; else if (!field.localized && field.defaultValue !== undefined) result[field.name] = field.defaultValue; else if (field.type === 'array' || field.type === 'blocks') result[field.name] = [] } return result }
function initialModelValues(model: DashboardModel): EditorData { const result: EditorData = {}; for (const field of model.fields) { if ((!model.publishing || !field.localized) && field.defaultValue !== undefined) result[field.name] = field.defaultValue; else if (field.type === 'array' || field.type === 'blocks') result[field.name] = [] } return result }
function isTemporaryRowId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('new:')
}

function visitStructureRows(fields: readonly DashboardField[], data: EditorData, visit: (item: EditorData, path: string) => void, base = ''): void {
  for (const field of fields) {
    const value = data[field.name]
    const path = base ? `${base}.${field.name}` : field.name
    if (field.type === 'group' && isRecord(value)) {
      visitStructureRows(field.fields ?? [], value, visit, path)
    } else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
      value.forEach((item, index) => {
        if (!isRecord(item)) return
        const itemPath = `${path}.${index}`
        visit(item, itemPath)
        const children = field.type === 'blocks' ? field.blocks?.find(block => block.id === item.type)?.fields : field.fields
        visitStructureRows(children ?? [], item, visit, itemPath)
      })
    }
  }
}

function persistedStructureData(fields: readonly DashboardField[], input: EditorData): EditorData {
  const data = structuredClone(input)
  visitStructureRows(fields, data, row => { if (isTemporaryRowId(row.id)) delete row.id })
  stripDerivedFields(fields, data)
  return data
}

function stripDerivedFields(fields: readonly DashboardField[], data: EditorData): void {
  for (const field of fields) {
    if (field.type === 'computed' || field.type === 'generated') { delete data[field.name]; continue }
    const value = data[field.name]
    if (field.type === 'group' && isRecord(value)) stripDerivedFields(field.fields ?? [], value)
    else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) for (const row of value) {
      if (!isRecord(row)) continue
      const children = field.type === 'blocks' ? field.blocks?.find(block => block.id === row.type)?.fields : field.fields
      if (children) stripDerivedFields(children, row)
    }
  }
}

function withTemporaryStructureIds(field: DashboardField, value: unknown): unknown {
  const copy = structuredClone(value)
  const data = { [field.name]: copy }
  visitStructureRows([field], data, row => { row.id = `new:${crypto.randomUUID()}` })
  return data[field.name]
}

function collectFormErrorPaths(errors: unknown, prefix = ''): string[] {
  if (Array.isArray(errors)) return errors.flatMap((value, index) => collectFormErrorPaths(value, prefix ? `${prefix}.${index}` : String(index)))
  if (!isRecord(errors)) return []
  const paths = typeof errors.type === 'string' && prefix ? [prefix] : []
  for (const [key, value] of Object.entries(errors)) {
    if (key === 'type' || key === 'ref' || key === 'types' || key === 'message') continue
    if (key === 'root' && isRecord(value) && typeof value.type === 'string') {
      if (prefix) paths.push(prefix)
      continue
    }
    paths.push(...collectFormErrorPaths(value, prefix ? `${prefix}.${key}` : key))
  }
  return [...new Set(paths)]
}

function hasValidationError(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasValidationError)
  if (!isRecord(value)) return false
  if (typeof value.type === 'string') return true
  return Object.entries(value).some(([key, child]) => !['ref', 'types', 'message'].includes(key) && hasValidationError(child))
}

function stable(value: unknown): string { if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`; if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`; return JSON.stringify(value) ?? 'undefined' }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function humanize(value: string): string {
  const leaf = value.split('.').filter(segment => !/^\d+$/.test(segment)).at(-1) ?? value
  return leaf.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/^./, char => char.toUpperCase())
}
function toLocalDateTime(value: string): string { const date = new Date(value); if (Number.isNaN(date.getTime())) return ''; const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000); return local.toISOString().slice(0, 16) }
function validationPath(error: unknown, root: string): string | undefined {
  const raw = error instanceof DashboardRequestError ? error.validation?.path ?? error.validationIssues[0]?.path : undefined
  return raw ? validationIssueFieldPath(raw, root) : undefined
}
// Match the submitted row, even when another edit moved it while the save was in flight.
function validationIssueFieldPath(raw: string, root: string): string | undefined {
  if (!raw) return undefined
  const prefix = [root, 'document'].find(candidate => raw.startsWith(`${candidate}.`))
  if (!prefix) return undefined
  const path = raw.slice(prefix.length + 1).replaceAll('[', '.').replaceAll(']', '')
  return path.split('.').every(part => /^[a-zA-Z0-9_-]+$/.test(part) &&
    part !== 'constructor' && part !== 'prototype' && part !== '__proto__') ? path : undefined
}
function validationIssueError(error: DashboardRequestError, issue: ValidationIssue): DashboardRequestError {
  return new DashboardRequestError(error.status, error.code, error.message, error.issues,
    { path: issue.path, reason: 'invalid', literalMessage: issue.message }, error.params, error.presentation, error.errorReason, [issue])
}
