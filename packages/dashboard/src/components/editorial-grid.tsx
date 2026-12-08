import { useRef, type KeyboardEvent, type ReactNode } from 'react'

export type EditorialGridColumn = { id: string; header: ReactNode }
export type EditorialGridRow = { id: string; label: string }

const fieldColumnWidth = 220
const minLanguageWidth = 280
const maxLanguageWidth = 480

export function EditorialGrid({ columns, rows, renderCell, label }: {
  columns: EditorialGridColumn[]
  rows: EditorialGridRow[]
  renderCell(rowId: string, columnId: string): ReactNode
  label: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const minWidth = fieldColumnWidth + columns.length * minLanguageWidth
  const maxWidth = fieldColumnWidth + columns.length * maxLanguageWidth
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return
    const cell = event.target.closest<HTMLElement>('[data-grid-row][data-grid-column]')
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
  const cellBorder = 'border-e border-b border-border align-middle'
  return <div ref={root} data-slot="editorial-grid" onKeyDown={onKeyDown}
    className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-muted scroll-pt-10"
    style={{ scrollPaddingInlineStart: fieldColumnWidth }}>
    <table role="grid" aria-label={label} className="table-fixed border-separate border-spacing-0 text-[13px] leading-5 text-foreground"
      style={{ width: `clamp(${minWidth}px, 100%, ${maxWidth}px)` }}>
      <colgroup>
        <col style={{ width: fieldColumnWidth }} />
        {columns.map(column => <col key={column.id} />)}
      </colgroup>
      <thead className="sticky top-0 z-20">
        <tr>
          <th scope="col" className={`sticky start-0 z-10 h-10 bg-background ${cellBorder}`} />
          {columns.map(column => <th key={column.id} scope="col" className={`h-10 bg-background px-4 text-start font-medium ${cellBorder}`}>
            {column.header}
          </th>)}
        </tr>
      </thead>
      <tbody>{rows.map((row, rowIndex) => <tr key={row.id} className="h-14">
        <th scope="row" className={`sticky start-0 z-10 bg-background px-4 py-3 text-start font-medium wrap-anywhere ${cellBorder}`}>{row.label}</th>
        {columns.map((column, columnIndex) => <td key={column.id} role="gridcell" tabIndex={0}
          data-grid-row={rowIndex} data-grid-column={columnIndex}
          className={`group/cell bg-background px-4 py-3 wrap-anywhere not-focus-within:hover:bg-background-hover focus-within:bg-selection focus-within:ring-2 focus-within:ring-interactive focus-within:ring-inset outline-hidden forced-colors:focus-within:outline-2 forced-colors:focus-within:-outline-offset-2 ${cellBorder}`}>
          {renderCell(row.id, column.id)}
        </td>)}
      </tr>)}</tbody>
    </table>
  </div>
}
