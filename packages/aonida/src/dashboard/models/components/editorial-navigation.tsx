import { Icon } from '../../components/ui/icon.js'
import { isUnavailableResource } from '../../workspace/workspace-access.js'
import { useTranslation } from 'react-i18next'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DashboardClient } from '../../api/client.js'
import type { DashboardDocument, DashboardModel } from 'aonida/contracts/dashboard'
import type { LocalizationVariant } from '@aonida/modules/browser'
import { DocumentStatus } from './editorial-components.js'
import { displayValue, formatDate } from '../../components/dashboard-format.js'
import { Badge } from '../../components/ui/badge.js'
import { Button } from '../../components/ui/button.js'
import { IconButton } from '../../components/ui/button.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { Select } from "../../components/ui/select.js"
import { Tooltip } from '../../components/ui/tooltip.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { icons } from '../../components/icons.js'
import { Drawer } from '../../components/ui/drawer.js'
import { ScrollArea } from '../../components/ui/scroll-area.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message } from '../../i18n/errors.js'
import { InspectorExtensionsContext } from '../../extensions/inspector-extensions.js'
import { useBootstrap } from '../../api/dashboard-queries.js'
import { useDashboardLayout } from '../../layouts/use-dashboard-layout.js'

export const editorialFilters = [
  ['all', 'editor.document.outline.filterAll'], ['required', 'editor.document.outline.filterRequired'], ['empty', 'editor.document.outline.filterEmpty'],
  ['errors', 'editor.document.outline.filterErrors'], ['modified', 'editor.document.outline.filterModified'], ['unsaved', 'editor.document.outline.filterUnsaved'],
  ['shared', 'editor.document.outline.filterShared'], ['localized', 'editor.document.outline.filterLocalized'],
] as const

export type EditorialFilter = typeof editorialFilters[number][0]

export const EditorialFields = createContext<{
  filter: EditorialFilter
  workspace: boolean
  readOnly: boolean
  historyEpoch(): number
  rowId(id: string): string
  acknowledged(name: string): unknown
  published?: ((name: string) => unknown) | undefined
  stored(name: string): unknown
  link(field: string): Promise<void>
} | null>(null)

export function editorialField(root: HTMLElement, key: string): HTMLElement | undefined {
  const fields = [...root.querySelectorAll<HTMLElement>('[data-editorial-field]')]
  const exact = fields.filter(field => field.dataset.editorialField === key)
  const unique = exact.length === 1 ? exact[0] : undefined
  if (!key.includes('#media:')) return unique
  let identity: unknown
  try { identity = JSON.parse(key) } catch { return undefined }
  if (!Array.isArray(identity)) return undefined
  const marker = identity.at(-1)
  if (typeof marker !== 'string' || !marker.startsWith('#media:'))
    return unique
  const id = marker.slice('#media:'.length)
  if (!id) return undefined
  const parent = JSON.stringify(identity.slice(0, -1))
  const parents = fields.filter(field => field.dataset.editorialField === parent)
  if (parents.length !== 1) return undefined
  const matches = [...parents[0]!.querySelectorAll<HTMLElement>('[data-editorial-node]')]
    .filter(node => node.dataset.editorialNode === id)
  return matches.length === 1 ? matches[0] : undefined
}

export interface MediaOccurrenceDestination {
  readonly model: string
  readonly id: string
  readonly kind: 'asset' | 'poster'
}

export function mediaOccurrenceTargetMatches(field: HTMLElement, target: MediaOccurrenceDestination): boolean {
  return target.kind === 'poster'
    ? field.dataset.editorialPosterModel === target.model && field.dataset.editorialPosterId === target.id
    : field.dataset.editorialMediaModel === target.model && field.dataset.editorialMediaId === target.id
}

export function nearestEditorialField(root: HTMLElement, key: string): HTMLElement | undefined {
  let identity: unknown
  try { identity = JSON.parse(key) } catch { return undefined }
  if (!Array.isArray(identity) || identity.length < 3) return undefined
  for (let length = identity.length - 1; length >= 2; length--) {
    const candidate = editorialField(root, JSON.stringify(identity.slice(0, length)))
    if (candidate) return candidate
  }
  return undefined
}

/** A lazy rich-text editor may mount after the initial navigation frame. */
export function scheduleEditorialReveal(root: HTMLElement | null, key: string, reveal: () => void) {
  let frame: number
  let observer: MutationObserver | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  const parent = root && key.includes('#media:') && nearestEditorialField(root, key)
  const schedule = () => {
    observer?.disconnect()
    clearTimeout(timeout)
    frame = requestAnimationFrame(reveal)
  }
  if (parent && !parent.querySelector('[data-editorial-rich-text-ready]')) {
    observer = new MutationObserver(() => {
      if (parent.querySelector('[data-editorial-rich-text-ready]')) schedule()
    })
    observer.observe(parent, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-editorial-rich-text-ready'] })
    timeout = setTimeout(schedule, 3000)
  } else schedule()
  return () => {
    observer?.disconnect()
    clearTimeout(timeout)
    if (frame !== undefined) cancelAnimationFrame(frame)
  }
}

export function revealEditorialField(field: HTMLElement, block: ScrollLogicalPosition = 'center', focus: 'control' | 'container' = 'control'): boolean {
  const hidden = field.closest<HTMLElement>('[hidden]')
  if (hidden && !hidden.matches('[role="tabpanel"][data-editorial-tab-panel]')) return false
  if (field instanceof HTMLDetailsElement) field.open = true
  for (let ancestor = field.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
  }
  if (focus === 'container') {
    field.scrollIntoView({ block })
    field.focus({ preventScroll: true })
    return true
  }
  const itemSummary = field.hasAttribute('data-editorial-item')
    ? field.querySelector<HTMLElement>(':scope > details > summary')
    : undefined
  if (itemSummary?.parentElement instanceof HTMLDetailsElement) itemSummary.parentElement.open = true
  field.scrollIntoView({ block })
  const controlSelector = 'input:not([type=hidden]):enabled, textarea:enabled, select:not([aria-hidden=true]):enabled, [contenteditable=true], [data-editorial-control]:not(:disabled)'
  const focusTarget = field.matches(controlSelector) ? field : field.querySelector<HTMLElement>(controlSelector)
  const disclosure = itemSummary ?? field.querySelector<HTMLElement>(':scope > summary')
  const target = disclosure ?? focusTarget ?? field
  target.focus({ preventScroll: true })
  return true
}

type OutlineNode = { entry: HTMLElement; key: string; target: string; label: string; description: string; children: OutlineNode[] }

function outlineTree(entries: readonly HTMLElement[], unnamed: string): OutlineNode[] {
  const nodes: OutlineNode[] = []
  const byEntry = new Map<HTMLElement, OutlineNode>()
  const byKey = new Map<string, OutlineNode>()
  for (const entry of entries) {
    const key = entry.dataset.editorialField ?? entry.dataset.editorialOutlineKey
    if (!key) continue
    const existing = byKey.get(key)
    if (existing) {
      byEntry.set(entry, existing)
      continue
    }
    const node: OutlineNode = { entry, key, target: entry.dataset.editorialField ?? '', label: entry.dataset.editorialLabel || unnamed, description: '', children: [] }
    nodes.push(node)
    byEntry.set(entry, node)
    byKey.set(key, node)
  }
  const roots: OutlineNode[] = []
  for (const node of nodes) {
    let ancestor = node.entry.parentElement?.closest<HTMLElement>('[data-editorial-field], [data-editorial-outline-key]')
    let parent: OutlineNode | undefined
    while (ancestor && !parent) {
      const candidate = byEntry.get(ancestor)
      if (candidate !== node) parent = candidate
      ancestor = ancestor.parentElement?.closest<HTMLElement>('[data-editorial-field], [data-editorial-outline-key]')
    }
    if (parent && parent !== node && !parent.children.some(child => child.key === node.key)) parent.children.push(node)
    else roots.push(node)
  }
  const keepMeaningful = (node: OutlineNode): boolean => {
    node.children = node.children.filter(keepMeaningful)
    return node.entry.hasAttribute('data-editorial-field') || node.children.length > 0
  }
  for (let index = roots.length - 1; index >= 0; index -= 1) if (!keepMeaningful(roots[index]!)) roots.splice(index, 1)
  const describe = (node: OutlineNode, parents: readonly string[]) => {
    if (!node.target) node.target = node.children.map(firstTarget).find(Boolean) ?? ''
    node.description = [...parents, node.label].join(' / ')
    node.children.forEach(child => describe(child, [...parents, node.label]))
  }
  roots.forEach(node => describe(node, []))
  return roots
}

function firstTarget(node: OutlineNode): string {
  return node.target || node.children.map(firstTarget).find(Boolean) || ''
}

function outlineHasError(node: OutlineNode): boolean {
  return node.entry.dataset.editorialInvalid === 'true' || node.children.some(outlineHasError)
}

export function DocumentNavigation({ root, active, filter, onFilter, onReveal, onClose, inspector }: {
  root: HTMLElement | null
  active?: string | undefined
  filter: EditorialFilter
  onFilter(filter: EditorialFilter): void
  onReveal(key: string, keepOpen: boolean): void
  onClose(): void
  inspector: { client: DashboardClient; model: DashboardModel; document: DashboardDocument; locale?: string | undefined; coverage?: LocalizationVariant | undefined; readOnly: boolean }
}) {
  const { t, i18n } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const [inspecting, setInspecting] = useState(false)
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 80rem)').matches)
  const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null)
  const [outlineRevision, setOutlineRevision] = useState(0)
  const resultsList = useRef<HTMLElement>(null)
  useEffect(() => {
    const media = window.matchMedia('(min-width: 80rem)')
    const update = () => setDesktop(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    if (!root) return
    const observer = new MutationObserver(records => {
      const containsOutlineEntry = (node: Node) => node instanceof Element &&
        (node.matches('[data-editorial-field], [data-editorial-outline-key], [data-editorial-item], [data-editorial-section]') ||
          Boolean(node.querySelector('[data-editorial-field], [data-editorial-outline-key], [data-editorial-item], [data-editorial-section]')))
      if (records.some(record => record.type === 'attributes' ||
        [...record.addedNodes, ...record.removedNodes].some(containsOutlineEntry))) {
        setOutlineRevision(revision => revision + 1)
      }
    })
    observer.observe(root, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-editorial-field', 'data-editorial-label', 'data-editorial-search', 'data-editorial-invalid', 'data-translation-visible', 'hidden'] })
    return () => observer.disconnect()
  }, [root])
  const entries = useMemo(() => root ? [...root.querySelectorAll<HTMLElement>('[data-editorial-field], [data-editorial-outline-key]')].filter(entry => {
    const hidden = entry.closest<HTMLElement>('[hidden]')
    const inTabPanel = entry.closest<HTMLElement>('[role="tabpanel"][data-editorial-tab-panel]')
    const tabPanel = entry.matches('[role="tabpanel"][data-editorial-tab-panel]')
    const fieldEntry = entry.hasAttribute('data-editorial-field')
    const hasVisibleField = Boolean(entry.querySelector('[data-editorial-field]:not([hidden])'))
    const visibleSection = fieldEntry || tabPanel || hasVisibleField && (Boolean(inTabPanel) || entry.getClientRects().length > 0)
    return visibleSection && (!hidden || hidden.matches('[role="tabpanel"][data-editorial-tab-panel]') || tabPanel) &&
      !entry.closest('[data-editorial-translation-group]:not(:has([data-translation-visible=true]))')
  }) : [], [root, outlineRevision])
  const normalizedQuery = query.trim().toLocaleLowerCase(i18n.language)
  const keywords = useMemo(() => normalizedQuery.split(/\s+/).filter(Boolean), [normalizedQuery])
  const tree = useMemo(() => outlineTree(entries, t('editor.document.outline.unnamedField')),
    [entries, i18n.language, t])
  const results = useMemo(() => {
    const filterTree = (node: OutlineNode): OutlineNode | undefined => {
      const children = node.children.map(filterTree).filter((child): child is OutlineNode => Boolean(child))
      const searchable = `${node.description} ${node.entry.dataset.editorialSearch ?? ''}`.toLocaleLowerCase(i18n.language)
      const matches = keywords.every(word => searchable.includes(word))
      return matches || children.length ? { ...node, children: matches ? node.children : children } : undefined
    }
    return tree.map(filterTree).filter((node): node is OutlineNode => Boolean(node))
  }, [i18n.language, keywords, tree])
  const allKeys = useMemo(() => entries.flatMap(entry => entry.dataset.editorialField ?? entry.dataset.editorialOutlineKey ?? []), [entries])
  const isExpanded = (key: string) => expanded === null || expanded.has(key)
  const toggle = (key: string) => setExpanded(current => {
    const next = new Set(current ?? allKeys)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const changeExpanded = (open: boolean) => setExpanded(open ? null : new Set())
  const treeContent = (nodes: readonly OutlineNode[], depth = 0): ReactNode => nodes.map(node => {
    const hasChildren = node.children.length > 0
    const open = keywords.length > 0 || isExpanded(node.key)
    const invalid = outlineHasError(node)
    return <li key={node.key} className="min-w-0">
      <div className="flex min-w-0 items-center gap-1">
        {hasChildren && !keywords.length ? <IconButton type="button" size="small" variant="ghost" aria-label={t(open ? 'editor.document.outline.collapseField' : 'editor.document.outline.expandField', { field: node.label })}
          aria-expanded={open} onClick={() => toggle(node.key)}>{open ? <Icon icon={icons.control.caretDown} /> : <Icon icon={icons.control.right} />}</IconButton> : <span aria-hidden="true" className="size-7 shrink-0" />}
        <Button type="button" size="sm" variant="ghost" aria-current={node.target === active ? 'location' : undefined}
          className="h-auto min-w-0 flex-1 justify-start whitespace-normal" disabled={!node.target}
          onClick={() => onReveal(node.target, desktop)}>
          <span className="min-w-0 text-start wrap-anywhere">{node.label}</span>
          {invalid && <Badge className="ms-auto shrink-0" aria-label={t('editor.document.outline.hasError')}>!</Badge>}
        </Button>
      </div>
      {hasChildren && open && <ul className={`ms-3 grid gap-1 border-s border-ui-border-base ps-2 ${depth > 4 ? 'ms-1' : ''}`}>{treeContent(node.children, depth + 1)}</ul>}
    </li>
  })
  const outlineLabel = t('editor.document.outline.fields')
  const outlineResults = <>
    <ul className="grid gap-1">{treeContent(results)}</ul>
    {!results.length && <Text size="small" className="text-ui-fg-subtle">{t('editor.document.outline.noMatches')}</Text>}
  </>
  const content = inspecting ? <DocumentInspector {...inspector} /> : <div className="grid min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-3">
    <SearchInput aria-label={t('editor.document.outline.find')} value={query}
      onChange={event => setQuery(event.target.value)} onKeyDown={event => {
        if (event.nativeEvent.isComposing || !results.length) return
        if (event.key === 'Enter' && query.trim()) {
          event.preventDefault()
          const first = flattenOutline(results)[0]
          if (first) onReveal(first.key, desktop)
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          resultsList.current?.querySelector<HTMLButtonElement>('button:not([aria-label])')?.focus()
        }
      }} />
    <div className="flex flex-wrap gap-2">
      <Select size="small" value={filter} onValueChange={value => {
        const match = editorialFilters.find(([id]) => id === value)
        if (match) onFilter(match[0])
      }}><Select.Trigger aria-label={t('editor.document.outline.filter')} className="w-auto"><Select.Value /></Select.Trigger>
        <Select.Content>{editorialFilters.filter(([id]) => id === 'modified' ? !inspector.readOnly && inspector.model.publishing
          : id === 'unsaved' ? !inspector.readOnly : true).map(([id, title]) => <Select.Item key={id} value={id}>{t(title)}</Select.Item>)}</Select.Content>
      </Select>
      {filter !== 'all' && <Button type="button" size="sm" variant="ghost" onClick={() => onFilter('all')}><Icon icon={icons.action.restore} />{t('editor.document.outline.reset')}</Button>}
      <Button type="button" size="sm" variant="secondary" disabled={keywords.length > 0} onClick={() => changeExpanded(true)}><Icon icon={icons.control.expand} />{t('editor.document.outline.expand')}</Button>
      <Button type="button" size="sm" variant="secondary" disabled={keywords.length > 0} onClick={() => changeExpanded(false)}><Icon icon={icons.control.collapse} />{t('editor.document.outline.collapse')}</Button>
    </div>
    {desktop
      ? <ScrollArea viewportProps={{ render: <nav ref={resultsList} aria-label={outlineLabel} /> }}>{outlineResults}</ScrollArea>
      : <nav ref={resultsList} aria-label={outlineLabel}>{outlineResults}</nav>}
  </div>
  const switchPane = <Button type="button" size="sm" variant="ghost" onClick={() => setInspecting(value => !value)}>
    {inspecting ? t('editor.document.outline.back') : t('editor.document.inspector.title')}
  </Button>
  const heading = <div className="flex items-start justify-between gap-2 rtl:flex-row-reverse">
    <div className="min-w-0"><Heading level="h3">{inspecting ? t('editor.document.inspector.title') : t('editor.document.outline.title')}</Heading>
      <Text size="xsmall" className="text-ui-fg-subtle">{inspecting ? t('editor.document.inspector.metadata') : t('editor.document.outline.filterDescription')}</Text></div>
    <div className="flex shrink-0 items-center gap-1 rtl:flex-row-reverse">
      {switchPane}
      <Tooltip content={t('common.actions.close')}><IconButton type="button" size="small" variant="ghost" aria-label={t('common.actions.close')} onClick={onClose}><Icon icon={icons.control.close} /></IconButton></Tooltip>
    </div>
  </div>
  if (desktop) return <aside aria-label={t('editor.document.outline.title')} className="sticky top-[calc(var(--workspace-header-height,0px)+0.5rem)] grid max-h-[calc(100vh-12rem)] min-h-64 min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden rounded-lg border border-ui-border-base bg-ui-bg-base p-4">
    {heading}{inspecting ? <ScrollArea>{content}</ScrollArea> : content}
  </aside>
  return <Drawer open onOpenChange={open => { if (!open) onClose() }}>
    <Drawer.Content>
      <Drawer.Header><Drawer.Title>{inspecting ? t('editor.document.inspector.title') : t('editor.document.outline.title')}</Drawer.Title></Drawer.Header>
      <Drawer.Body>
        <Drawer.Description className="mb-4">{inspecting ? t('editor.document.inspector.metadata') : t('editor.document.outline.filterDescription')}</Drawer.Description>
        <div className="grid min-h-0 gap-4"><div className="flex justify-end">{switchPane}</div>{content}</div>
      </Drawer.Body>
    </Drawer.Content>
  </Drawer>
}

function flattenOutline(nodes: readonly OutlineNode[]): OutlineNode[] {
  return nodes.flatMap(node => [node, ...flattenOutline(node.children)])
}

function DocumentInspector({ client, model, document, locale, coverage, readOnly }: Parameters<typeof DocumentNavigation>[0]['inspector']) {
  const { t, i18n } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const { uiPlayground, extensions } = useContext(InspectorExtensionsContext)
  const [showDeveloperDetails, setShowDeveloperDetails] = useState(false)
  const revisions = useQuery({ queryKey: ['dashboard', 'revisions', model.id, document.id, locale, 1],
    queryFn: ({ signal }) => client.getRevisions(model.id, document.id, locale, { mode: 'page', page: 1, limit: 20, total: true }, signal),
    enabled: model.publishing && !readOnly })
  const revision = isUnavailableResource(revisions.error) ? undefined : revisions.data?.results[0]
  const extensionContext = useMemo(() => ({
    modelId: model.id,
    documentId: document.id,
    collectionLabel: model.label,
    ...(locale ? { locale } : {}),
    perspective: readOnly ? 'published' as const : 'all-content' as const,
    ...(!readOnly && document.version !== undefined ? { version: document.version } : {}),
  }), [document.id, document.version, locale, model.id, model.label, readOnly])
  const extensionSections = extensions.flatMap(extension => {
    let contributed: ReturnType<typeof extension.inspect>
    try { contributed = extension.inspect(extensionContext) } catch { return [] }
    const items = contributed.filter(item => item && typeof item.id === 'string' && typeof item.labelKey === 'string'
      && ['string', 'number', 'boolean'].includes(typeof item.value)
      && i18n.exists(`modules.${extension.id}.${item.labelKey}`, { ns: 'dashboard' }))
    return items.length ? [{ extension, items }] : []
  })
  const fieldPaths = model.fields.flatMap(field => collectInspectorFieldPaths(field))
  const copyIdentifier = (value: string, label: string) => <Tooltip content={label}>
    <IconButton type="button" size="small" variant="ghost" aria-label={label} onClick={() => {
      if (!navigator.clipboard) { toast.error(message('developer.inspector.copyFailed')); return }
      void navigator.clipboard.writeText(value).then(
        () => toast.success(message('developer.inspector.copied')),
        () => toast.error(message('developer.inspector.copyFailed')),
      )
    }}><Icon icon={icons.action.copy} /></IconButton>
  </Tooltip>
  const copyTechnical = (value: string, kind: string) => copyIdentifier(value, t('developer.inspector.copyIdentifier', { kind }))
  const bootstrap = useBootstrap().data
  const rows: { id: string; label: string; value: ReactNode; required?: true }[] = [
    { id: 'document', label: t('editor.document.id'), required: true,
      value: <div className="flex items-center gap-2"><code className="wrap-anywhere">{document.id}</code>{copyIdentifier(document.id, t('editor.document.copyId'))}</div> },
    { id: 'collection', label: t('common.content.collection'), required: true, value: model.label },
    { id: 'locale', label: t('localization.locale'), value: locale },
    { id: 'publication', label: t('editor.document.publication'), value: model.publishing
      ? <DocumentStatus status={coverage?.status ?? document.status ?? (readOnly ? 'published' : 'draft')} /> : undefined },
    { id: 'created', label: t('editor.document.created'), value: model.system?.createdAt !== false && document.createdAt ? formatDate(document.createdAt, i18n.language) : undefined },
    { id: 'updated', label: t('editor.document.updated'), value: model.system?.updatedAt !== false && document.updatedAt ? formatDate(document.updatedAt, i18n.language) : undefined },
    { id: 'version', label: t('editor.document.version'), value: !readOnly ? document.version : undefined },
    { id: 'coverage', label: t('editor.document.inspector.translationCoverage'), value: coverage
      ? t('editor.document.requiredCoverage', { complete: coverage.complete, count: coverage.required }) : undefined },
    { id: 'revision', label: t('editor.document.inspector.latestRevision'), value: revision
      ? <div className="flex items-center gap-2"><code className="wrap-anywhere">{revision.id}</code>{copyIdentifier(revision.id, t('editor.document.inspector.copyRevision'))}</div> : undefined },
  ]
  const byId = new Map(rows.map(row => [row.id, row]))
  const layout = useDashboardLayout({
    id: 'content.document.inspector', zones: [{ id: 'details' }],
    entries: rows.map(row => ({ id: row.id, zone: 'details', ...(row.required ? { required: true } : { hideable: true }) })),
  }, bootstrap?.workspaceIdentity, bootstrap?.recoveryIdentity, entry => byId.get(entry.id)!.label)
  return <div className="min-h-0">
    {layout.editor}
    <dl className="grid gap-4 text-sm [&_dt]:text-ui-fg-subtle [&_dd]:mt-0.5">
      {layout.resolved.zones.details?.map(entry => {
        const row = byId.get(entry.id)!
        return row.value !== undefined ? <div key={row.id}><dt>{row.label}</dt><dd>{row.value}</dd></div> : null
      })}
    {extensionSections.map(({ extension, items }) => <div key={extension.id}>
      <dt>{t(`modules.${extension.id}.inspector.title`, { ns: 'dashboard', defaultValue: t('developer.inspector.extensionDetails') })}</dt>
      <dd><dl className="grid gap-2">
        {items.map(item => <div key={item.id}><dt>{t(`modules.${extension.id}.${item.labelKey}`, { ns: 'dashboard' })}</dt><dd className="flex items-center gap-2"><span className="min-w-0 wrap-anywhere">{displayValue(item.value, t)}</span>{item.copyable && typeof item.value === 'string' && copyTechnical(item.value, t(`modules.${extension.id}.${item.labelKey}`, { ns: 'dashboard' }))}</dd></div>)}
      </dl></dd>
    </div>)}
    {uiPlayground && <div>
      <dt>{t('developer.inspector.title')}</dt>
      <dd className="grid gap-2"><Button type="button" size="sm" variant="ghost" className="w-fit" aria-expanded={showDeveloperDetails}
        onClick={() => setShowDeveloperDetails(value => !value)}>{showDeveloperDetails ? <Icon icon={icons.control.hide} /> : <Icon icon={icons.action.preview} />}{t(showDeveloperDetails ? 'developer.inspector.hide' : 'developer.inspector.show')}</Button>
        {showDeveloperDetails && <dl className="grid gap-2">
          <div><dt>{t('developer.inspector.modelId')}</dt><dd className="flex items-center gap-2"><code className="wrap-anywhere">{model.id}</code>{copyTechnical(model.id, t('developer.inspector.modelId'))}</dd></div>
          <div><dt>{t('developer.inspector.localeScope')}</dt><dd>{model.localization === 'none' ? t('developer.inspector.sharedScope') : locale ?? t('localization.allLocales')}</dd></div>
          <div><dt>{t('developer.inspector.perspective')}</dt><dd>{t(readOnly ? 'common.status.published' : 'publishing.draftPerspective')}</dd></div>
          {fieldPaths.map(path => <div key={path}><dt>{t('developer.inspector.fieldPath')}</dt><dd className="flex items-center gap-2"><code className="wrap-anywhere">{path}</code>{copyTechnical(path, t('developer.inspector.fieldPath'))}</dd></div>)}
        </dl>}
      </dd>
    </div>}
    </dl>
  </div>
}

function collectInspectorFieldPaths(field: DashboardModel['fields'][number]): string[] {
  return [field.path, ...(field.fields ?? []).flatMap(collectInspectorFieldPaths), ...(field.blocks ?? []).flatMap(block => block.fields.flatMap(collectInspectorFieldPaths))]
}
