import { Fragment, memo, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TranslationGridPreference } from '../core/workspace/workspace-preferences.js'

export type EditorialGridColumn = { id: string; label: string; header: ReactNode }
export type EditorialGridRow = { id: string; label: string }

const fieldColumnWidth = 220
const minLanguageWidth = 280
const maxLanguageWidth = 480
const cellBorder = 'border-e border-b border-border align-middle'

type GridRowsProps = {
  columns: readonly EditorialGridColumn[]
  rows: EditorialGridRow[]
  renderCell(rowId: string, columnId: string, position: EditorialGridCellPosition): ReactNode
}

export type EditorialGridCellPosition = { row: number; column: number; language: string }

function isCellSurface(event: MouseEvent<HTMLTableCellElement>) {
  const { currentTarget, target } = event
  return target instanceof Element && currentTarget.contains(target) && !target.closest('button, a, input, textarea, select')
}

export function EditorialGridCell({ position, editing = false, onEdit, ...props }:
  Pick<ComponentProps<'td'>, 'children' | 'onBlur' | 'onKeyDown'> & {
    position: EditorialGridCellPosition
    editing?: boolean
    onEdit?: (() => void) | undefined
  }) {
  return <td {...props} role="gridcell" tabIndex={0} aria-keyshortcuts={onEdit ? 'Enter F2' : undefined}
    data-grid-row={position.row} data-grid-column={position.column} data-grid-language={position.language} data-editing={editing}
    className={`group/cell bg-background px-4 py-3 wrap-anywhere not-focus-within:hover:bg-background-hover data-[editing=false]:focus-within:bg-selection focus-within:ring-2 focus-within:ring-interactive focus-within:ring-inset outline-hidden forced-colors:focus-within:outline-2 forced-colors:focus-within:-outline-offset-2 ${cellBorder}`}
    onClick={event => {
      if (!editing && isCellSurface(event)) event.currentTarget.focus({ preventScroll: true })
    }}
    onDoubleClick={event => {
      if (!editing && onEdit && isCellSurface(event)) {
        event.preventDefault()
        onEdit()
      }
    }} />
}

type ColumnEdge = 'before' | 'after'
type DropTarget = { id: string; edge: ColumnEdge }
type ResizeSession = { id: string; pointer: number; start: number; width: number; direction: 1 | -1 }

function columnWidth(width: number) {
  return Math.min(maxLanguageWidth, Math.max(minLanguageWidth, Math.round(width)))
}

function widthAt(session: ResizeSession, x: number) {
  return columnWidth(session.width + (x - session.start) * session.direction)
}

function inlineDirection(node: HTMLElement) {
  return getComputedStyle(node).direction === 'rtl' ? -1 : 1
}

function columnEdge(node: HTMLElement, x: number): ColumnEdge {
  const bounds = node.getBoundingClientRect()
  return (x - bounds.left - bounds.width / 2) * inlineDirection(node) < 0 ? 'before' : 'after'
}

export function EditorialGrid({ columns, rows, renderCell, label, layout, onLayoutChange }: GridRowsProps & {
  label: string
  layout: TranslationGridPreference
  onLayoutChange(layout: TranslationGridPreference): void
}) {
  const { t } = useTranslation('dashboard')
  const root = useRef<HTMLDivElement>(null)
  const reorder = useRef<string | undefined>(undefined)
  const [dropTarget, setDropTarget] = useState<DropTarget>()
  const resize = useRef<ResizeSession | undefined>(undefined)
  const [previewWidth, setPreviewWidth] = useState<{ id: string; width: number }>()
  const orderedColumns = useMemo(() => {
    const byId = new Map(columns.map(column => [column.id, column]))
    return [...new Set([...layout.order, ...byId.keys()])].flatMap(id => {
      const column = byId.get(id)
      return column ? [column] : []
    })
  }, [columns, layout.order])
  const widths = orderedColumns.map(({ id }) => previewWidth?.id === id ? previewWidth.width
    : Object.hasOwn(layout.widths, id) ? columnWidth(layout.widths[id]!) : undefined)
  const totalWith = (fallback: number) => widths.reduce<number>((total, width) => total + (width ?? fallback), fieldColumnWidth)
  const minWidth = totalWith(minLanguageWidth)
  const maxWidth = totalWith(maxLanguageWidth)

  const moveColumn = (id: string, target: string, edge: ColumnEdge) => {
    if (id === target) return
    const order = orderedColumns.map(column => column.id)
    const next = order.filter(column => column !== id)
    const targetIndex = next.indexOf(target)
    if (targetIndex < 0 || !order.includes(id)) return
    next.splice(targetIndex + Number(edge === 'after'), 0, id)
    if (next.some((column, index) => column !== order[index])) onLayoutChange({ ...layout, order: next })
  }
  const endReorder = () => {
    reorder.current = undefined
    setDropTarget(undefined)
  }
  const endResize = () => {
    resize.current = undefined
    setPreviewWidth(undefined)
  }
  const saveWidth = (id: string, width: number) => {
    if (layout.widths[id] !== width) onLayoutChange({ ...layout, widths: { ...layout.widths, [id]: width } })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return
    const cell = event.target.closest<HTMLElement>('[data-grid-row][data-grid-column]')
    if (event.target !== cell) return
    const row = Number(cell.dataset.gridRow)
    const column = Number(cell.dataset.gridColumn)
    let nextRow = row
    let nextColumn = column
    if (event.key === 'ArrowUp') nextRow--
    else if (event.key === 'ArrowDown') nextRow++
    else if (event.key === 'ArrowLeft') nextColumn--
    else if (event.key === 'ArrowRight') nextColumn++
    else return
    event.preventDefault()
    root.current?.querySelector<HTMLElement>(`[data-grid-row="${nextRow}"][data-grid-column="${nextColumn}"]`)?.focus()
  }
  return <div ref={root} data-slot="editorial-grid" onKeyDown={onKeyDown}
    className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-muted scroll-pt-10"
    style={{ scrollPaddingInlineStart: fieldColumnWidth }}>
    <table role="grid" aria-label={label} className="table-fixed border-separate border-spacing-0 text-[13px] leading-5 text-foreground"
      style={{ width: `clamp(${minWidth}px, 100%, ${maxWidth}px)` }}>
      <colgroup>
        <col style={{ width: fieldColumnWidth }} />
        {orderedColumns.map((column, index) => <col key={column.id} style={{ width: widths[index] }} />)}
      </colgroup>
      <thead className="sticky top-0 z-20">
        <tr>
          <th scope="col" className={`sticky start-0 z-10 h-10 bg-muted ${cellBorder}`} />
          {orderedColumns.map(({ id, label: language, header }, index) => <th key={id} scope="col" tabIndex={0}
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
            data-drop-edge={dropTarget?.id === id ? dropTarget.edge : undefined}
            className={`relative h-10 bg-muted p-0 text-start font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-interactive
              after:pointer-events-none after:absolute after:inset-y-0 after:z-10 after:hidden after:w-0.5 after:bg-interactive
              data-[drop-edge=before]:after:start-0 data-[drop-edge=after]:after:end-0 data-[drop-edge]:after:block ${cellBorder}`}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || !event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
              event.preventDefault()
              const element = event.currentTarget
              const direction = (event.key === 'ArrowRight' ? 1 : -1) * inlineDirection(element)
              const target = orderedColumns[index + direction]
              if (!target) return
              moveColumn(id, target.id, direction > 0 ? 'after' : 'before')
              requestAnimationFrame(() => { if (element.isConnected) element.focus() })
            }}
            onDragOver={event => {
              const source = reorder.current
              if (!source) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              if (source === id) { setDropTarget(undefined); return }
              const edge = columnEdge(event.currentTarget, event.clientX)
              setDropTarget(current => current?.id === id && current.edge === edge ? current : { id, edge })
            }}
            onDrop={event => {
              if (!reorder.current) return
              event.preventDefault()
              moveColumn(reorder.current, id, columnEdge(event.currentTarget, event.clientX))
              endReorder()
            }}>
            <div className="flex h-full cursor-grab items-center px-4 select-none active:cursor-grabbing [&_img]:pointer-events-none" draggable
              onDragStart={event => {
                reorder.current = id
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', language)
              }} onDragEnd={endReorder}>
              {header}
            </div>
            <div role="separator" aria-orientation="vertical" aria-label={t('localization.grid.resizeColumn', { language })}
              aria-valuemin={minLanguageWidth} aria-valuemax={maxLanguageWidth}
              aria-valuenow={widths[index]} aria-valuetext={widths[index] === undefined ? t('localization.grid.automaticWidth') : undefined}
              tabIndex={0} data-resizing={previewWidth?.id === id ? '' : undefined}
              className="absolute inset-y-0 end-0 z-10 w-2 touch-none cursor-col-resize outline-hidden after:absolute after:inset-y-0 after:end-0 after:w-0.5 hover:after:bg-interactive focus-visible:after:bg-interactive data-resizing:after:bg-interactive"
              onKeyDown={event => {
                const element = event.currentTarget
                if (event.key === 'Escape' && resize.current?.id === id) {
                  event.preventDefault()
                  const { pointer } = resize.current
                  endResize()
                  if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer)
                  return
                }
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const currentWidth = element.parentElement!.getBoundingClientRect().width
                const width = event.key === 'Home' ? minLanguageWidth : event.key === 'End' ? maxLanguageWidth
                  : columnWidth(currentWidth + (event.key === 'ArrowRight' ? 16 : -16) * inlineDirection(element))
                saveWidth(id, width)
              }}
              onPointerDown={event => {
                if (event.button !== 0 || resize.current) return
                const element = event.currentTarget
                event.preventDefault()
                element.focus({ preventScroll: true })
                resize.current = { id, pointer: event.pointerId, start: event.clientX,
                  width: element.parentElement!.getBoundingClientRect().width, direction: inlineDirection(element) }
                element.setPointerCapture(event.pointerId)
              }}
              onPointerMove={event => {
                const session = resize.current
                if (session?.pointer !== event.pointerId || event.clientX === session.start && !previewWidth) return
                const width = widthAt(session, event.clientX)
                setPreviewWidth(current => current?.width === width ? current : { id, width })
              }}
              onPointerUp={event => {
                const session = resize.current
                if (session?.pointer !== event.pointerId) return
                const width = widthAt(session, event.clientX)
                endResize()
                if (width !== columnWidth(session.width)) saveWidth(id, width)
              }}
              onLostPointerCapture={event => { if (resize.current?.pointer === event.pointerId) endResize() }} />
          </th>)}
        </tr>
      </thead>
      <GridRows columns={orderedColumns} rows={rows} renderCell={renderCell} />
    </table>
  </div>
}

const GridRows = memo(function GridRows({ columns, rows, renderCell }: GridRowsProps) {
  return <tbody>{rows.map((row, rowIndex) => <tr key={row.id} className="h-14">
    <th scope="row" className={`sticky start-0 z-10 bg-muted px-4 py-3 text-start font-medium wrap-anywhere ${cellBorder}`}>{row.label}</th>
    {columns.map((column, columnIndex) => <Fragment key={column.id}>
      {renderCell(row.id, column.id, { row: rowIndex, column: columnIndex, language: column.id })}
    </Fragment>)}
  </tr>)}</tbody>
})
