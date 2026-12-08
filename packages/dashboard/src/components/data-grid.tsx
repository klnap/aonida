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
  readonly onPaste?: (row: number, column: number, values: readonly (readonly string[])[]) => void
  readonly onClipboardLimit?: () => void
  readonly onCellKeyDown?: (event: KeyboardEvent<HTMLTableElement>) => boolean
  readonly className?: string
}

/** Small semantic grid primitive shared by structured field editors. */
export function DataGrid<Row extends { readonly id: string }>({ label, rows, columns, rowActions, onPaste, onClipboardLimit, onCellKeyDown, className }: DataGridProps<Row>) {
  const id = useId()
  const root = useRef<HTMLTableElement>(null)
  const [focus, setFocus] = useState<{ row: number; column: number }>({ row: 0, column: 0 })
  const [selection, setSelection] = useState<{ start: { row: number; column: number }; end: { row: number; column: number } }>()
  const range = selection && {
    top: Math.min(selection.start.row, selection.end.row), bottom: Math.max(selection.start.row, selection.end.row),
    left: Math.min(selection.start.column, selection.end.column), right: Math.max(selection.start.column, selection.end.column),
  }
  const moveFocus = (row: number, column: number) => {
    if (!rows.length || !columns.length) return
    const next = { row: Math.max(0, Math.min(rows.length - 1, row)), column: Math.max(0, Math.min(columns.length - 1, column)) }
    setFocus(next)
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
    moveFocus(destination.row, destination.column)
  }
  const onCopy = (event: ClipboardEvent<HTMLTableElement>) => {
    if (!range || range.top === range.bottom && range.left === range.right || !event.clipboardData) return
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
    const text = event.clipboardData.getData('text/plain')
    if (!text || new TextEncoder().encode(text).byteLength > 1_000_000) { event.preventDefault(); onClipboardLimit?.(); return }
    const values = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(line => line.split('\t'))
    if (values.length > 1 || values[0]!.length > 1) {
      event.preventDefault()
      onPaste(focus.row, focus.column, values)
    }
  }
  return <ScrollArea horizontal className={cn('max-h-[28rem] min-w-0 rounded-md border border-border', className)}>
    <table ref={root} role="grid" aria-label={label} aria-rowcount={rows.length + 1} aria-colcount={columns.length + (rowActions ? 1 : 0)} onKeyDown={onKeyDown} onCopy={onCopy} onPasteCapture={onPasteCapture}
      className="w-max min-w-full border-separate border-spacing-0 text-[13px] leading-5 text-foreground">
      <thead className="sticky top-0 z-10 bg-muted text-muted-foreground"><tr>
        {columns.map(column => <th key={column.id} id={`${id}-column-${column.id}`} scope="col" className="border-b border-e border-border p-1.5 text-start font-medium last:border-e-0">
          {column.header ?? column.label}
        </th>)}
        {rowActions && <th className="sticky end-0 w-9 border-b border-border bg-muted p-1" scope="col"><span className="sr-only">Row actions</span></th>}
      </tr></thead>
    <tbody>{rows.map((row, rowIndex) => <tr key={row.id} data-grid-row-id={row.id} aria-rowindex={rowIndex + 2} className="group/row">
        {columns.map((column, columnIndex) => {
          const selected = range && rowIndex >= range.top && rowIndex <= range.bottom && columnIndex >= range.left && columnIndex <= range.right
          return <td key={column.id} role="gridcell" aria-colindex={columnIndex + 1} headers={`${id}-column-${column.id}`} data-grid-row={rowIndex} data-grid-column={columnIndex}
            onFocusCapture={() => setFocus({ row: rowIndex, column: columnIndex })}
            onClick={event => setSelection(previous => event.shiftKey && previous
              ? { ...previous, end: { row: rowIndex, column: columnIndex } }
              : { start: { row: rowIndex, column: columnIndex }, end: { row: rowIndex, column: columnIndex } })}
            className={cn('min-w-32 border-b border-e border-border p-0 last:border-e-0', selected && 'bg-selection/50 outline outline-1 -outline-offset-1 outline-ring/60')}>
            {column.renderCell(row, rowIndex, columnIndex)}
          </td>
        })}
        {rowActions && <td className="sticky end-0 border-b border-border bg-background p-0.5 group-hover/row:bg-background-hover">{rowActions(row, rowIndex)}</td>}
      </tr>)}</tbody>
    </table>
  </ScrollArea>
}
