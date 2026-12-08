import { lazy, Suspense } from 'react'
import { IconBox, IconBuildingStore, IconCategory, IconDeviceLaptop, IconLuggage, IconMapPin, IconRun, IconShirt, IconShoppingBag, IconTag } from '@tabler/icons-react'
import { icons } from '../../components/icons.js'

export const defaultHierarchyIcon = 'IconFolderFilled'
const builtInIcons = new Map(Object.entries({ IconBox, IconBuildingStore, IconCategory, IconDeviceLaptop, IconLuggage, IconMapPin, IconRun, IconShirt, IconShoppingBag, IconTag }))

async function importCatalog() {
  const { default: loaders } = await import('@tabler/icons-react/dynamic-imports')
  return new Map(Object.entries(loaders).map(([name, load]) => {
    const id = `Icon${name.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('')}`
    return [id, load] as const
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
      const load = (await loadCatalog()).get(id)
      if (load) return await load()
    } catch { /* A missing icon should keep the rest of the tree usable. */ }
    return { default: icons.content.folderOutline }
  })
}

const customIcons = new Map<string, ReturnType<typeof lazyTablerIcon>>()

export function HierarchyIcon({ name, expanded = false }: { name: string | null; expanded?: boolean }) {
  if (!name || name === defaultHierarchyIcon) {
    const Icon = expanded ? icons.content.folderOpen : icons.content.folder
    return <Icon data-slot="hierarchy-folder" aria-hidden="true" />
  }
  const size = 'size-4 shrink-0 text-interactive'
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
