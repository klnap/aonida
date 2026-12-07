import { IconArrowDown as ArrowDownMini, IconArrowUp as ArrowUpMini } from '@tabler/icons-react'
import { DropdownMenu } from "./ui/dropdown-menu.js"
import { createContext, useState } from 'react'
import { useTranslation } from 'react-i18next'

export type ReferenceGallery = {
  label: string
  model: string
  scope: string
  ids(): string[]
  replace(ids: string[]): void
  available(): boolean
  focus(): void
}

export const ReferenceGalleries = createContext<Readonly<{ current: Map<string, () => ReferenceGallery | undefined> }> | null>(null)

export function useListSelection() {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  return {
    selected,
    toggle(id: string, checked: boolean) {
      setSelected(previous => {
        const next = new Set(previous)
        if (checked) next.add(id)
        else next.delete(id)
        return next
      })
    },
    remove(ids: readonly string[]) {
      setSelected(previous => new Set([...previous].filter(id => !ids.includes(id))))
    },
    clear() { setSelected(new Set()) },
  }
}

export function moveListItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items]
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}

export function moveListSelection(ids: readonly string[], selected: ReadonlySet<string>, direction: -1 | 1): string[] {
  const next = [...ids]
  for (let index = direction < 0 ? 1 : next.length - 2; index >= 0 && index < next.length; index -= direction) {
    const current = next[index]!
    const neighbor = next[index + direction]!
    if (selected.has(current) && !selected.has(neighbor)) {
      next[index] = neighbor
      next[index + direction] = current
    }
  }
  return next
}

export function ListMoveItems({ index, total, disabled, onMove }: {
  index: number; total: number; disabled?: boolean; onMove(to: number): void
}) {
  const { t } = useTranslation('dashboard')
  return <>
    {index > 0 && <>
      <DropdownMenu.Item disabled={disabled} onSelect={() => onMove(0)}><ArrowUpMini className="me-2 shrink-0" aria-hidden />{t('editor.fields.array.moveFirst')}</DropdownMenu.Item>
      <DropdownMenu.Item disabled={disabled} onSelect={() => onMove(index - 1)}><ArrowUpMini className="me-2 shrink-0" aria-hidden />{t('editor.fields.array.moveUp')}</DropdownMenu.Item>
    </>}
    {index < total - 1 && <>
      <DropdownMenu.Item disabled={disabled} onSelect={() => onMove(index + 1)}><ArrowDownMini className="me-2 shrink-0" aria-hidden />{t('editor.fields.array.moveDown')}</DropdownMenu.Item>
      <DropdownMenu.Item disabled={disabled} onSelect={() => onMove(total - 1)}><ArrowDownMini className="me-2 shrink-0" aria-hidden />{t('editor.fields.array.moveLast')}</DropdownMenu.Item>
    </>}
  </>
}

export function useListHistory<Edit>(epoch: number) {
  const [history, setHistory] = useState<{ epoch: number; undo: Edit[]; redo: Edit[] }>({ epoch, undo: [], redo: [] })
  const undo = history.epoch === epoch ? history.undo : []
  const redo = history.epoch === epoch ? history.redo : []
  return {
    canUndo: undo.length > 0,
    canRedo: redo.length > 0,
    remember(edit: Edit) {
      setHistory({ epoch, undo: [...undo.slice(-19), edit], redo: [] })
    },
    travel(direction: 'undo' | 'redo', apply: (edit: Edit) => boolean) {
      const edit = (direction === 'undo' ? undo : redo).at(-1)
      if (!edit) return
      if (!apply(edit)) setHistory({ epoch, undo: [], redo: [] })
      else if (direction === 'undo') setHistory({ epoch, undo: undo.slice(0, -1), redo: [...redo, edit] })
      else setHistory({ epoch, undo: [...undo, edit], redo: redo.slice(0, -1) })
    },
  }
}
