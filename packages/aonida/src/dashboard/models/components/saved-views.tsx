import { useAppForm, useField } from '../form-hooks.js'
import { Icon } from '../../components/ui/icon.js'
import { perspectiveFilterExpression } from '../../api/dashboard-queries.js'
import { collectionFieldRenames, renameCollectionSort, renameFieldKeys } from '../../workspace/collection-field-renames.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Label } from '../../components/ui/label.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Popover } from '../../components/ui/popover.js'
import { Tooltip } from '../../components/ui/tooltip.js'
import { Text } from '../../components/ui/typography.js'
import { useTranslation } from 'react-i18next'
import { canFilterCollectionField, collectionFilterWhere, collectionSortFields, isCollectionFilterValue, parseFilterExpression, statusFilterWhere } from 'aonida/contracts/dashboard'
import type { DashboardField } from 'aonida/contracts/dashboard'
import { message, messageText } from '../../i18n/errors.js'
import type { DashboardMessage } from '../../i18n/errors.js'

type ViewState = Pick<import('../../api/dashboard-queries.js').SearchState, 'q' | 'filters' | 'filterExpression' | 'sort' | 'translation' | 'publication'> & {
  readonly columnVisibility?: Readonly<Record<string, boolean>>
  readonly columnOrder?: readonly string[]
}
export type SavedView = { id: string; name: string; state: ViewState }
type ViewAvailability = { publicationAvailable: boolean; translationAvailable: boolean; publicationTranslationAvailable: boolean }
type Props = Partial<ViewAvailability> & { storageScope: string; modelId: string; legacyKey?: string | undefined; fields: readonly DashboardField[]; columns: readonly string[]; value: ViewState; selected: string; onApply(state: ViewState, id?: string): void }
const VERSION = 2

function storageKey(scope: string, model: string) {
  return `tbd-studio:${encodeURIComponent(scope)}:${model}:saved-views:v${VERSION}`
}
function previousStorageKey(scope: string, model: string) {
  return `tbd-studio:${encodeURIComponent(scope)}:${model}:saved-views:v1`
}

export function legacySavedViewKey(endpoint: string, actor: string, model: string) {
  if (actor === 'local:admin' && endpoint === new URL('/api/admin', window.location.origin).href)
    return `tbd-studio:${encodeURIComponent(window.location.origin)}:${model}:saved-views:v1`
}

export function readSavedViews(scope: string, model: string, legacyKey?: string, fields: readonly DashboardField[] = []) {
  const stored = localStorage.getItem(storageKey(scope, model))
  const previous = stored === null ? localStorage.getItem(previousStorageKey(scope, model)) : null
  const legacy = stored === null && previous === null && legacyKey ? localStorage.getItem(legacyKey) : null
  const raw: unknown = JSON.parse(stored ?? previous ?? legacy ?? '[]')
  const source = Array.isArray(raw) ? raw.slice(0, 100).filter(isSavedView) : []
  const renames = collectionFieldRenames(fields)
  const views = source.map(view => {
    const state = renameViewState(view.state, renames)
    return state === view.state ? view : { ...view, state }
  })
  return { views, needsMigration: previous !== null || legacy !== null || Array.isArray(raw) && views.length !== raw.length ||
    views.some((view, index) => view !== source[index]) }
}

function renameViewState(state: ViewState, renames: ReadonlyMap<string, string>): ViewState {
  const filters = state.filters && typeof state.filters === 'object' && !Array.isArray(state.filters)
    ? renameFieldKeys(state.filters, renames) : state.filters
  const columnVisibility = state.columnVisibility && typeof state.columnVisibility === 'object' && !Array.isArray(state.columnVisibility)
    ? renameFieldKeys(state.columnVisibility, renames) : state.columnVisibility
  const columnOrder = Array.isArray(state.columnOrder) && state.columnOrder.some(id => renames.has(id))
    ? [...new Set(state.columnOrder.map(id => renames.get(id) ?? id))] : state.columnOrder
  const rawExpression = parseFilterExpression(state.filterExpression)
  const filterExpression = rawExpression?.some(condition => renames.has(condition.field))
    ? rawExpression.map(condition => ({ ...condition, field: renames.get(condition.field) ?? condition.field })) : state.filterExpression
  const sort = typeof state.sort === 'string' ? renameCollectionSort(state.sort, renames) : state.sort
  if (filters === state.filters && filterExpression === state.filterExpression && columnVisibility === state.columnVisibility && columnOrder === state.columnOrder && sort === state.sort) return state
  return { ...state, filters, filterExpression, sort, ...(columnVisibility === undefined ? {} : { columnVisibility }), ...(columnOrder === undefined ? {} : { columnOrder }) }
}

function stateForPerspective(state: ViewState, availability: ViewAvailability): ViewState {
  return {
    ...state,
    filterExpression: perspectiveFilterExpression(state.filterExpression, availability),
    publication: availability.publicationAvailable ? state.publication : undefined,
    translation: availability.translationAvailable && (availability.publicationTranslationAvailable ||
      state.translation === 'missing' || state.translation === 'exists') ? state.translation : undefined,
  }
}

function viewFields(fields: readonly DashboardField[]) {
  return new Map(fields.filter(canFilterCollectionField).map(field => [field.name, field]))
}

function viewSorts(fields: readonly DashboardField[]) {
  return new Set(['id', 'createdAt', 'updatedAt', ...collectionSortFields(fields).map(field => field.id)])
}

export function prepareSavedView(view: SavedView, fields: readonly DashboardField[], availability: ViewAvailability, columns: readonly string[]) {
  const previous = renameViewState(view.state, collectionFieldRenames(fields))
  const state = stateForPerspective(sanitizeState(previous, viewFields(fields), viewSorts(fields), columns), availability)
  const criteriaUnavailable = Object.keys(state.filters ?? {}).length !== Object.keys(previous.filters ?? {}).length ||
    previous.publication !== state.publication || previous.translation !== state.translation ||
    (previous.filterExpression?.length ?? 0) !== (state.filterExpression?.length ?? 0) ||
    Boolean(previous.sort && previous.sort !== '-updatedAt' && previous.sort !== state.sort) ||
    Boolean(Array.isArray(previous.columnOrder) && previous.columnOrder.some(id => !columns.includes(id))) ||
    Boolean(previous.columnVisibility && typeof previous.columnVisibility === 'object' &&
      Object.keys(previous.columnVisibility).some(id => !columns.includes(id)))
  return { state, criteriaUnavailable }
}

export function confirmSavedViewCriteria(prompt: ReturnType<typeof useDashboardPrompt>, view: SavedView) {
  return prompt(t => ({ title: t('collections.views.unavailableCriteriaTitle', { view: view.name }),
    description: t('collections.views.unavailableCriteriaDescription'),
    confirmText: t('common.actions.apply'), confirmIcon: icons.control.selected, cancelText: t('common.actions.cancel') }))
}

export function SavedViews({ storageScope, modelId, legacyKey, fields, columns, publicationAvailable = true, translationAvailable = true, publicationTranslationAvailable = true, value, selected, onApply }: Props) {
  const { t } = useTranslation('dashboard')
  const prompt = useDashboardPrompt()
  const key = storageKey(storageScope, modelId)
  const [views, setViews] = useState<SavedView[]>([])
  const viewForm = useAppForm({ defaultValues: { name: '' }, onSubmit: () => save() })
  const nameField = useField({ form: viewForm, name: 'name' })
  const name = nameField.state.value
  const [error, setError] = useState<DashboardMessage>()
  const nameId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState<"save" | "rename" | null>(null)
  const allowedFields = useMemo(() => viewFields(fields), [fields])
  const allowedSorts = useMemo(() => viewSorts(fields), [fields])

  useEffect(() => {
    try {
      const { views, needsMigration } = readSavedViews(storageScope, modelId, legacyKey, fields)
      setViews(views)
      if (needsMigration) localStorage.setItem(key, JSON.stringify(views))
    } catch { setViews([]) }
  }, [fields, key, legacyKey, modelId, storageScope])

  const availability = { publicationAvailable, translationAvailable, publicationTranslationAvailable }
  const forPerspective = (state: ViewState) => stateForPerspective(state, availability)
  const apply = async (view: SavedView) => {
    const { state, criteriaUnavailable } = prepareSavedView(view, fields, availability, columns)
    if (criteriaUnavailable && !await confirmSavedViewCriteria(prompt, view)) return
    onApply(state, view.id)
  }
  const persist = (next: SavedView[]): boolean => {
    if (next.length > 100) {
      setError(message('collections.views.tooMany'))
      return false
    }
    try { localStorage.setItem(key, JSON.stringify(next)); setViews(next); return true } catch { setError(message('collections.views.storageFailed')); return false }
  }
  const save = (): void => {
    const cleanName = name.trim().slice(0, 64)
    if (!cleanName) return
    const existing = editing === 'rename' ? views.find(view => view.id === selected) : undefined
    if (editing === 'rename' && !existing) return
    const nextView = { id: existing?.id ?? crypto.randomUUID(), name: cleanName, state: editing === 'rename' && existing ? existing.state : sanitizeState(value, allowedFields, allowedSorts, columns) }
    if (!persist(existing ? views.map(view => view.id === existing.id ? nextView : view) : [...views, nextView])) return
    if (!existing) onApply(nextView.state, nextView.id)
    nameField.handleChange('')
    setError(undefined)
    setEditing(null)
  }
  const duplicate = (): void => {
    const current = views.find(view => view.id === selected)
    if (!current) return
    const copy = { ...current, id: crypto.randomUUID(), name: t('collections.views.copyName', { view: current.name.slice(0, 59) }).slice(0, 64) }
    if (persist([...views, copy])) void apply(copy)
  }
  const remove = async (): Promise<void> => {
    const current = views.find(view => view.id === selected)
    if (!current || !await prompt(t => ({ title: t('collections.views.deleteTitle', { view: current.name }), description: t('collections.views.deleteDescription'), variant: 'danger', confirmText: t('collections.views.delete'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel') }))) return
    if (persist(views.filter(view => view.id !== current.id))) onApply(value)
  }

  const active = views.find(view => view.id === selected)
  const definition = sanitizeState(value, allowedFields, allowedSorts, columns)
  const changed = active && (
    JSON.stringify(forPerspective(sanitizeState(active.state, allowedFields, allowedSorts, columns))) !== JSON.stringify(forPerspective(definition)) ||
    Object.keys(active.state.filters ?? {}).length !== Object.keys(sanitizeState(active.state, allowedFields, allowedSorts, columns).filters ?? {}).length ||
    Boolean(active.state.sort && active.state.sort !== '-updatedAt' && !allowedSorts.has(active.state.sort.replace(/^-/, ''))))
  const updateView = (view: SavedView) => {
    const state = {
      ...definition,
      ...(!publicationAvailable && view.state.publication ? { publication: view.state.publication } : {}),
      ...(!forPerspective(view.state).translation && view.state.translation ? { translation: view.state.translation } : {}),
    }
    setError(undefined)
    persist(views.map(item => item.id === view.id ? { ...item, state } : item))
  }
  const edit = (mode: 'save' | 'rename') => {
    setError(undefined)
    nameField.handleChange(mode === 'rename' ? active?.name ?? '' : '')
    setEditing(mode)
  }
  const viewsLabel = t('collections.views.ariaLabel', { view: active?.name ?? t('collections.views.default'), modified: changed ? t('collections.views.modifiedSuffix') : '' })
  return <div className="min-w-0">
    <Popover open={editing !== null} onOpenChange={open => { if (!open) setEditing(null) }}>
      <div className="relative flex justify-end">
        {/* The positioning anchor is disabled. Keep it outside the menu button's ancestry. */}
        <Popover.Anchor asChild><span aria-hidden="true" className="pointer-events-none absolute inset-0" /></Popover.Anchor>
        <DropdownMenu>
          <Tooltip content={viewsLabel}>
            <DropdownMenu.Trigger asChild>
              <IconButton ref={trigger} type="button" size="small" variant="ghost" className={`relative ${active ? 'bg-ui-bg-subtle text-ui-fg-base' : ''}`} aria-label={viewsLabel}>
                <Icon icon={icons.content.savedViews} />
                {changed && <span aria-hidden="true" className="absolute end-1 top-1 size-1.5 rounded-full bg-ui-bg-interactive" />}
              </IconButton>
            </DropdownMenu.Trigger>
          </Tooltip>
          <DropdownMenu.Content align="end" className={`p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5 max-h-[var(--available-height)]`}
            onCloseAutoFocus={event => { if (editing) event.preventDefault() }}>
            <DropdownMenu.RadioGroup value={active ? `view:${active.id}` : 'default'}>
              <DropdownMenu.RadioItem value="default" onSelect={() => onApply({})}><Icon icon={icons.content.savedViews} />{t('collections.views.default')}</DropdownMenu.RadioItem>
              {views.map(view => <DropdownMenu.RadioItem key={view.id} value={`view:${view.id}`} onSelect={() => void apply(view)}>
                <Icon icon={icons.content.savedViews} /><span className="max-w-56 truncate">{view.name}</span>
              </DropdownMenu.RadioItem>)}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator />
            <DropdownMenu.Item onSelect={() => edit('save')}><Icon icon={icons.action.create} /> {t('collections.views.saveAs')}</DropdownMenu.Item>
            {active && <>
              {changed && <DropdownMenu.Item onSelect={() => updateView(active)}>
                <Icon icon={icons.action.update} /> {t('collections.views.update')}
              </DropdownMenu.Item>}
              <DropdownMenu.Item onSelect={() => edit('rename')}><Icon icon={icons.action.edit} /> {t('collections.views.rename')}</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => { setError(undefined); duplicate() }}><Icon icon={icons.action.duplicate} /> {t('collections.views.duplicate')}</DropdownMenu.Item>
              <DropdownMenu.Item className="text-ui-fg-error" onSelect={() => { setError(undefined); void remove() }}><Icon icon={icons.action.delete} /> {t('collections.views.delete')}</DropdownMenu.Item>
            </>}
          </DropdownMenu.Content>
        </DropdownMenu>
      </div>
      <Popover.Content align="end" className="w-64 max-w-[calc(100vw-1rem)]" onCloseAutoFocus={event => {
        event.preventDefault()
        trigger.current?.focus({ preventScroll: true })
      }}>
        <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void viewForm.handleSubmit() }}>
          <div className="grid gap-1">
            <Label htmlFor={nameId}>{editing === 'rename' ? t('collections.views.renameTitle') : t('collections.views.newName')}</Label>
            <Input id={nameId} required maxLength={64} value={name} onChange={event => nameField.handleChange(event.target.value)} />
          </div>
          {error && <Text size="small" role="alert" className="text-ui-fg-error">{messageText(t, error)}</Text>}
          <div className="flex flex-wrap justify-end gap-2">
            <Popover.Close asChild><Button type="button" size="sm" variant="secondary">{t('collections.views.cancel')}</Button></Popover.Close>
            <Button type="submit" size="sm" disabled={!name.trim()}><Icon icon={icons.action.save} />{t('collections.views.save')}</Button>
          </div>
        </form>
      </Popover.Content>
    </Popover>
    {!editing && error && <Text size="small" role="alert" className="text-ui-fg-error">{messageText(t, error)}</Text>}
  </div>
}

function sanitizeState(state: ViewState, allowed: ReadonlyMap<string, DashboardField>, sorts: ReadonlySet<string>, columns: readonly string[]): ViewState {
  const filters = Object.fromEntries(Object.entries(state.filters ?? {}).filter(([name, value]) => {
    const field = allowed.get(name)
    return field && typeof value === 'string' && isCollectionFilterValue(field, value)
  }).sort(([a], [b]) => a.localeCompare(b)).slice(0, 32))
  const expression = parseFilterExpression(state.filterExpression)
  // Dropping one OR operand can change a whole view. Only keep an expression when every condition is available.
  const filterExpression = expression?.length && expression.every(condition => {
    const field = allowed.get(condition.field)
    return field ? collectionFilterWhere(field, condition) : statusFilterWhere(condition)
  }) ? expression : undefined
  const sort = typeof state.sort === 'string' && sorts.has(state.sort.replace(/^-/, '')) ? state.sort : undefined
  const columnVisibility = state.columnVisibility && typeof state.columnVisibility === 'object'
    ? Object.fromEntries(Object.entries(state.columnVisibility).filter(([id, visible]) => columns.includes(id) && typeof visible === 'boolean')) : undefined
  const columnOrder = Array.isArray(state.columnOrder)
    ? [...new Set(state.columnOrder.filter((id): id is string => typeof id === 'string' && columns.includes(id)))] : undefined
  return { ...(typeof state.q === 'string' && state.q ? { q: state.q.slice(0, 200) } : {}), ...(Object.keys(filters).length ? { filters } : {}), ...(filterExpression ? { filterExpression } : {}), ...(sort && sort !== '-updatedAt' ? { sort } : {}), ...(validTranslation(state.translation) ? { translation: state.translation } : {}), ...(state.publication === 'draft' || state.publication === 'published' || state.publication === 'modified' ? { publication: state.publication } : {}),
    ...(columnVisibility && Object.keys(columnVisibility).length ? { columnVisibility } : {}), ...(columnOrder?.length ? { columnOrder } : {}) }
}

function isSavedView(value: unknown): value is SavedView {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<SavedView>
  return typeof item.id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(item.id) && typeof item.name === 'string' &&
    item.name.trim().length > 0 && item.name.length <= 64 && Boolean(item.state && typeof item.state === 'object' && !Array.isArray(item.state)) &&
    JSON.stringify(item.state)!.length < 16_384
}

function validTranslation(value: unknown): value is NonNullable<ViewState['translation']> {
  return value === 'missing' || value === 'exists' || value === 'published' || value === 'unpublished'
}
