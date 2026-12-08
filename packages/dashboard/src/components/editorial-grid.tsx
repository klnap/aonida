import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ScrollArea } from './ui/scroll-area.js'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js'

export type EditorialGridColumn = { id: string; header: ReactNode }
export type EditorialGridRow = { id: string; label: string }

export function EditorialGrid({ columns, rows, renderCell, label }: {
  columns: EditorialGridColumn[]
  rows: EditorialGridRow[]
  renderCell(rowId: string, columnId: string): ReactNode
  label: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-grid-row][data-grid-column]')
    if (!cell) return
    const row = Number(cell.dataset.gridRow)
    const column = Number(cell.dataset.gridColumn)
    let nextRow = row
    let nextColumn = column
    if (event.key === 'ArrowUp') nextRow--
    else if (event.key === 'ArrowDown') nextRow++
    else if (event.key === 'ArrowLeft') nextColumn--
    else if (event.key === 'ArrowRight') nextColumn++
    else if (event.key === 'Enter' && event.target === cell) {
      event.preventDefault()
      cell.querySelector<HTMLElement>('input:not([type=hidden]),textarea,button,[tabindex="0"]')?.focus()
      return
    } else return
    event.preventDefault()
    root.current?.querySelector<HTMLElement>(`[data-grid-row="${nextRow}"][data-grid-column="${nextColumn}"]`)?.focus()
  }
  return <ScrollArea horizontal className="min-h-0 flex-1" viewportProps={{ onKeyDown }} contentClassName="min-w-full">
    <div ref={root} role="grid" aria-label={label} className="min-w-full">
      <Table appearance="grid" className="w-max min-w-full border-separate border-spacing-0">
        <TableHeader className="sticky top-0 z-20 [&_tr]:bg-muted">
          <TableRow className="hover:bg-muted">
            <TableHead className="sticky left-0 z-30 min-w-48 border-e border-border bg-muted px-4"> </TableHead>
            {columns.map(column => <TableHead key={column.id} className="sticky top-0 min-w-64 border-e border-border bg-muted px-4">{column.header}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>{rows.map((row, rowIndex) => <TableRow key={row.id} role="row">
          <TableHead scope="row" className="sticky left-0 z-10 h-12 border-e border-border bg-background px-4">{row.label}</TableHead>
          {columns.map((column, columnIndex) => <TableCell key={column.id} role="gridcell" tabIndex={0}
            data-grid-row={rowIndex} data-grid-column={columnIndex}
            className="h-12 min-w-64 border-e border-border px-3 py-1.5 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring">
            {renderCell(row.id, column.id)}
          </TableCell>)}
        </TableRow>)}</TableBody>
      </Table>
    </div>
  </ScrollArea>
}
