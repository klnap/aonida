import { useId, useRef, useState } from 'react'
import type { ClipboardEvent, KeyboardEvent, ReactNode } from 'react'
import { cn } from 'cn'
import { ScrollArea } from './ui/scroll-area.js'

export interface DataGridColumn<Row> {
  readonly id: string
  readonly label: string
  readonly header?: ReactNode
  readonly renderCell: (row: Row, rowIndex: number, columnIndex: number) => ReactNode
  readonly copyCell: (row: Row) => string
}

export interface DataGridProps<Row extends { readonly id: string }> {
  readonly label: string
  readonly rows: readonly Row[]
  readonly columns: readonly DataGridColumn<Row>[]
  readonly rowActions?: (row: Row, rowIndex: number) => ReactNode
  readonly rowActionsLabel: string
  readonly onPaste?: (row: number, column: number, values: readonly (readonly string[])[]) => void
  readonly onClipboardLimit?: () => void
  readonly onCellKeyDown?: (event: KeyboardEvent<HTMLTableElement>) => boolean
  readonly className?: string
}

type GridCellIdentity = { readonly rowId: string; readonly columnId: string }

/** Small semantic grid primitive shared by structured field editors. */
export function DataGrid<Row extends { readonly id: string }>({ label, rows, columns, rowActions, rowActionsLabel, onPaste, onClipboardLimit, onCellKeyDown, className }: DataGridProps<Row>) {
  const id = useId()
  const root = useRef<HTMLTableElement>(null)
  const [selection, setSelection] = useState<{ start: GridCellIdentity; end: GridCellIdentity }>()
  const findRowIndex = (id: string) => rows.findIndex(row => row.id === id)
  const findColumnIndex = (id: string) => columns.findIndex(column => column.id === id)
  const startRow = selection ? findRowIndex(selection.start.rowId) : -1
  const endRow = selection ? findRowIndex(selection.end.rowId) : -1
  const startColumn = selection ? findColumnIndex(selection.start.columnId) : -1
  const endColumn = selection ? findColumnIndex(selection.end.columnId) : -1
  const range = selection && startRow >= 0 && endRow >= 0 && startColumn >= 0 && endColumn >= 0 ? {
    top: Math.min(startRow, endRow), bottom: Math.max(startRow, endRow),
    left: Math.min(startColumn, endColumn), right: Math.max(startColumn, endColumn),
  } : undefined
  const moveFocus = (row: number, column: number) => {
    if (!rows.length || !columns.length) return
    const next = { row: Math.max(0, Math.min(rows.length - 1, row)), column: Math.max(0, Math.min(columns.length - 1, column)) }
    setSelection(undefined)
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-grid-row="${next.row}"][data-grid-column="${next.column}"] input, [data-grid-row="${next.row}"][data-grid-column="${next.column}"] textarea, [data-grid-row="${next.row}"][data-grid-column="${next.column}"] select, [data-grid-row="${next.row}"][data-grid-column="${next.column}"] button`)?.focus())
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    if (onCellKeyDown?.(event)) return
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.closest('[data-grid-row]')) return
    const cell = target.closest<HTMLElement>('[data-grid-row]')!
    const row = Number(cell.dataset.gridRow), column = Number(cell.dataset.gridColumn)
    const select = target.closest('select')
    const input = target.closest('input,textarea')
    const multiline = input instanceof HTMLTextAreaElement
    const composing = (event.nativeEvent as KeyboardEvent['nativeEvent'] & { isComposing?: boolean }).isComposing
    if (composing || event.altKey || event.metaKey && !event.ctrlKey) return
    if (select && event.key !== 'Tab') return
    let destination: { row: number; column: number } | undefined
    if (event.key === 'Tab') {
      const current = row * columns.length + column
      const next = current + (event.shiftKey ? -1 : 1)
      if (next >= 0 && next < rows.length * columns.length) destination = { row: Math.floor(next / columns.length), column: next % columns.length }
    }
    if (event.key === 'ArrowUp' && !multiline) destination = { row: row - 1, column }
    if (event.key === 'ArrowDown' && !multiline) destination = { row: row + 1, column }
    if (event.key === 'ArrowLeft' && (!input || input.getAttribute('type') === 'checkbox' || event.ctrlKey)) destination = { row, column: column - 1 }
    if (event.key === 'ArrowRight' && (!input || input.getAttribute('type') === 'checkbox' || event.ctrlKey)) destination = { row, column: column + 1 }
    if (event.key === 'Enter' && !multiline) destination = { row: row + (event.shiftKey ? -1 : 1), column }
    if (!destination) return
    event.preventDefault()
    if (!event.shiftKey || event.key === 'Tab') {
      moveFocus(destination.row, destination.column)
      return
    }
    const next = { row: Math.max(0, Math.min(rows.length - 1, destination.row)), column: Math.max(0, Math.min(columns.length - 1, destination.column)) }
    const end = { rowId: rows[next.row]!.id, columnId: columns[next.column]!.id }
    setSelection(previous => ({ start: previous?.start ?? { rowId: rows[row]!.id, columnId: columns[column]!.id }, end }))
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-grid-row="${next.row}"][data-grid-column="${next.column}"] input, [data-grid-row="${next.row}"][data-grid-column="${next.column}"] textarea, [data-grid-row="${next.row}"][data-grid-column="${next.column}"] select, [data-grid-row="${next.row}"][data-grid-column="${next.column}"] button`)?.focus())
  }
  const onCopy = (event: ClipboardEvent<HTMLTableElement>) => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('td[data-grid-row]') || hasNativeTextSelection(target)) return
    if (!range || !event.clipboardData) return
    const cellCount = (range.bottom - range.top + 1) * (range.right - range.left + 1)
    if (cellCount > 10_000) { event.preventDefault(); onClipboardLimit?.(); return }
    const lines = rows.slice(range.top, range.bottom + 1).map(row => columns.slice(range.left, range.right + 1).map(column => column.copyCell(row)).join('\t'))
    const text = lines.join('\n')
    if (new TextEncoder().encode(text).byteLength > 1_000_000) { event.preventDefault(); onClipboardLimit?.(); return }
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
  }
  const onPasteCapture = (event: ClipboardEvent<HTMLTableElement>) => {
    if (!onPaste || !event.clipboardData) return
    const target = event.target
    const cell = target instanceof Element ? target.closest<HTMLElement>('td[data-grid-row][data-grid-column]') : null
    if (!cell) return
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    if (new TextEncoder().encode(text).byteLength > 1_000_000) { event.preventDefault(); onClipboardLimit?.(); return }
    if (isNativeTextEditor(target) && !/[\t\n]/.test(text)) return
    const values = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(line => line.split('\t'))
    event.preventDefault()
    onPaste(Number(cell.dataset.gridRow), Number(cell.dataset.gridColumn), values)
  }
  return <ScrollArea horizontal className={cn('max-h-[28rem] min-w-0 rounded-md border border-border', className)}>
    <table ref={root} role="grid" aria-label={label} aria-rowcount={rows.length + 1} aria-colcount={columns.length + (rowActions ? 1 : 0)} onKeyDown={onKeyDown} onCopy={onCopy} onPasteCapture={onPasteCapture}
      className="w-max min-w-full border-separate border-spacing-0 text-[13px] leading-5 text-foreground">
      <thead className="sticky top-0 z-10 bg-muted text-muted-foreground"><tr>
        {columns.map(column => <th key={column.id} id={`${id}-column-${column.id}`} scope="col" className="border-b border-e border-border p-1.5 text-start font-medium last:border-e-0">
          {column.header ?? column.label}
        </th>)}
        {rowActions && <th className="sticky end-0 w-9 border-b border-border bg-muted p-1" scope="col"><span className="sr-only">{rowActionsLabel}</span></th>}
      </tr></thead>
    <tbody>{rows.map((row, rowIndex) => <tr key={row.id} data-grid-row-id={row.id} aria-rowindex={rowIndex + 2} className="group/row">
        {columns.map((column, columnPosition) => {
          const selected = range && rowIndex >= range.top && rowIndex <= range.bottom && columnPosition >= range.left && columnPosition <= range.right
          return <td key={column.id} role="gridcell" aria-colindex={columnPosition + 1} headers={`${id}-column-${column.id}`} data-grid-row={rowIndex} data-grid-column={columnPosition}
            onClick={event => {
              const cell = { rowId: row.id, columnId: column.id }
              setSelection(previous => event.shiftKey && previous && findRowIndex(previous.start.rowId) >= 0 && findColumnIndex(previous.start.columnId) >= 0
                ? { ...previous, end: cell }
                : { start: cell, end: cell })
            }}
            className={cn('min-w-32 border-b border-e border-border p-0 last:border-e-0', selected && 'bg-selection/50 outline outline-1 -outline-offset-1 outline-ring/60')}>
            {column.renderCell(row, rowIndex, columnPosition)}
          </td>
        })}
        {rowActions && <td className="sticky end-0 border-b border-border bg-background p-0.5 group-hover/row:bg-background-hover">{rowActions(row, rowIndex)}</td>}
      </tr>)}</tbody>
    </table>
  </ScrollArea>
}

function hasNativeTextSelection(target: Element): boolean {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return target.selectionStart !== target.selectionEnd
  }
  return Boolean(window.getSelection()?.toString())
}

function isNativeTextEditor(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  return target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && target.type !== 'checkbox' && target.type !== 'radio'
}
