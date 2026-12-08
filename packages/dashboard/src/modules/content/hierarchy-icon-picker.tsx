import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { IconBox, IconBuildingStore, IconCategory, IconDeviceLaptop, IconLuggage, IconMapPin, IconRun, IconShirt, IconShoppingBag, IconTag } from '@tabler/icons-react'
import { ListBox, ListBoxItem } from 'react-aria-components/ListBox'
import { GridLayout, Size, Virtualizer } from 'react-aria-components/Virtualizer'
import { useTranslation } from 'react-i18next'
import { humanize } from '../../components/dashboard-format.js'
import { InlineError } from '../../components/dashboard-states.js'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Drawer } from '../../components/ui/drawer.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { Spinner } from '../../components/ui/spinner.js'

export const defaultHierarchyIcon = 'IconFolderFilled'
const builtInIcons = new Map(Object.entries({ IconBox, IconBuildingStore, IconCategory, IconDeviceLaptop, IconLuggage, IconMapPin, IconRun, IconShirt, IconShoppingBag, IconTag }))

async function importCatalog() {
  const { default: loaders } = await import('@tabler/icons-react/dynamic-imports')
  return new Map(Object.entries(loaders).map(([name, load]) => {
    const id = `Icon${name.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('')}`
    return [id, { id, name, label: humanize(name), load }] as const
  }))
}

let catalog: ReturnType<typeof importCatalog> | undefined
function loadCatalog() {
  return catalog ??= importCatalog().catch(error => {
    catalog = undefined
    throw error
  })
}

function lazyTablerIcon(id: string) {
  return lazy(async () => {
    try {
      const entry = (await loadCatalog()).get(id)
      if (entry) return await entry.load()
    } catch { /* A missing icon should keep the rest of the tree usable. */ }
    return { default: icons.content.folderOutline }
  })
}

const customIcons = new Map<string, ReturnType<typeof lazyTablerIcon>>()

export function HierarchyIcon({ name, expanded = false, className }: { name: string | null; expanded?: boolean; className?: string }) {
  if (!name || name === defaultHierarchyIcon) {
    const Icon = expanded ? icons.content.folderOpen : icons.content.folder
    return <Icon data-slot="hierarchy-folder" className={className} aria-hidden="true" />
  }
  const size = className ?? 'size-4 shrink-0 text-interactive'
  const BuiltInIcon = builtInIcons.get(name)
  if (BuiltInIcon) return <BuiltInIcon className={size} aria-hidden="true" />
  let Icon = customIcons.get(name)
  if (!Icon) {
    Icon = lazyTablerIcon(name)
    customIcons.set(name, Icon)
  }
  return <Suspense fallback={<span className={`inline-block ${size}`} aria-hidden="true" />}>
    <Icon className={size} aria-hidden="true" />
  </Suspense>
}

const iconLayout = {
  minItemSize: new Size(44, 44),
  maxItemSize: new Size(56, 44),
  minSpace: new Size(4, 4),
  padding: 2,
}

export function IconPicker({ value, onChange, label }: { value: string | null; onChange(value: string | null): Promise<void>; label: string }) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<unknown>()
  const pending = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const iconsQuery = useQuery({ queryKey: ['dashboard', 'tabler-icon-catalog'], queryFn: loadCatalog, enabled: open, staleTime: Infinity })
  const initial = value === defaultHierarchyIcon ? null : value
  const folderName = t('hierarchy.icons.names.folder')
  const options = useMemo(() => {
    if (!iconsQuery.data) return undefined
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    const folder = { id: defaultHierarchyIcon, name: 'folder', label: folderName }
    return [folder, ...iconsQuery.data.values()].filter(icon =>
      (icon === folder || icon.id !== defaultHierarchyIcon) && terms.every(term =>
        icon.name.includes(term) || icon.label.toLowerCase().includes(term) || icon.id.toLowerCase().includes(term)))
  }, [folderName, iconsQuery.data, query])
  const iconLabel = (id: string | null) => id ? iconsQuery.data?.get(id)?.label ?? humanize(id.slice(4)) : folderName

  function changeOpen(next: boolean) {
    if (pending.current) return
    if (next) {
      setSelected(initial)
      setQuery('')
      setSaveError(undefined)
    }
    setOpen(next)
  }

  async function save() {
    if (pending.current || selected === initial) return
    pending.current = true
    setSaving(true)
    setSaveError(undefined)
    try {
      await onChange(selected)
      setOpen(false)
    } catch (error) {
      setSaveError(error)
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return <Drawer open={open} onOpenChange={changeOpen}>
    <Drawer.Trigger render={<Button type="button" variant="outline" size="sm" className="min-w-0 max-w-48" aria-label={`${label}: ${iconLabel(initial)}`} />}>
      <HierarchyIcon name={initial} /><span className="truncate">{iconLabel(initial)}</span><icons.control.down aria-hidden="true" />
    </Drawer.Trigger>
    <Drawer.Content className="w-full sm:w-[min(90vw,28rem)]" initialFocus={inputRef}>
      <Drawer.Header><Drawer.Title>{label}</Drawer.Title></Drawer.Header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 py-4">
        <SearchInput ref={inputRef} aria-label={t('hierarchy.icons.search')} value={query} disabled={saving} onChange={event => {
          setQuery(event.target.value)
          listRef.current?.scrollTo({ top: 0 })
        }} />
        <div className="flex min-h-8 shrink-0 items-center gap-2 text-sm">
          <HierarchyIcon name={selected} /><span className="truncate">{iconLabel(selected)}</span>
          <Button type="button" variant="ghost" size="sm" className="ms-auto" disabled={saving || selected === null} onClick={() => setSelected(null)}>{t('hierarchy.icons.reset')}</Button>
        </div>
        {saveError !== undefined && <InlineError error={saveError} />}
        {iconsQuery.isError ? <InlineError error={iconsQuery.error} retry={() => void iconsQuery.refetch()} />
          : options ? <Virtualizer layout={GridLayout} layoutOptions={iconLayout}>
            <ListBox ref={listRef} items={options} layout="grid" selectionMode="single" disallowEmptySelection
              aria-label={t('hierarchy.icons.title')} selectedKeys={[selected ?? defaultHierarchyIcon]}
              onSelectionChange={keys => {
                if (saving || keys === 'all') return
                const id = keys.values().next().value
                if (typeof id === 'string') setSelected(id === defaultHierarchyIcon ? null : id)
              }}
              className="min-h-0 flex-1 overflow-auto outline-hidden"
              renderEmptyState={() => <p className="py-8 text-center text-sm text-muted-foreground">{t('hierarchy.icons.noMatches')}</p>}>
              {option => <ListBoxItem id={option.id} textValue={option.label} aria-label={option.label}
                className="cursor-pointer rounded-md text-interactive outline-hidden hover:bg-accent data-selected:bg-selection data-focus-visible:ring-2 data-focus-visible:ring-inset data-focus-visible:ring-ring">
                <span title={option.label} className="grid size-full place-items-center"><HierarchyIcon name={option.id} className="size-5 shrink-0" /></span>
              </ListBoxItem>}
            </ListBox>
          </Virtualizer> : <div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"><Spinner />{t('hierarchy.icons.loading')}</div>}
      </div>
      <Drawer.Footer>
        <Button type="button" variant="secondary" disabled={saving} onClick={() => changeOpen(false)}>{t('common.actions.cancel')}</Button>
        <Button type="button" loading={saving} disabled={selected === initial} onClick={() => void save()}>{t('common.actions.save')}</Button>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}
