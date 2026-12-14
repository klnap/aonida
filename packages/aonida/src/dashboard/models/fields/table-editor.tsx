import { IconButton } from "../../components/ui/button.js"
import { createTableColumnId, createTableRowId } from 'aonida/models/identity'
import { isSafeRichTextUrl } from 'aonida/contracts/dashboard'
import type { JsonValue, TableColumnType } from '@aonida/modules/browser'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { Icon } from '../../components/ui/icon.js'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Checkbox } from '../../components/ui/checkbox.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { icons } from '../../components/icons.js'
import { DataGrid } from '../../components/data-grid.js'
import type { DataGridColumn } from '../../components/data-grid.js'
import type { DashboardField } from 'aonida/contracts/dashboard'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message as uiMessage } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import { useContext, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { EditorialFields } from '../components/editorial-navigation.js'
import { moveListItem, useListHistory } from '../../components/list-item-actions.js'

type TableColumn = {
  id: string
  label: string
  type: TableColumnType
  required?: boolean
  defaultValue?: JsonValue
  min?: number
  max?: number
  minLength?: number
  maxLength?: number
  options?: readonly { value: string; label: string }[]
}
type ColumnUpdate = { [K in keyof TableColumn]?: TableColumn[K] | undefined }
type TableRow = { id: string; cells: Record<string, JsonValue> }
type TableValue = { columns?: TableColumn[]; rows: TableRow[] }
type Edit = { before: TableValue; after: TableValue }
const supportedTypes: readonly TableColumnType[] = ['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link']

export function TableEditor({ field, value, disabled: fieldDisabled, onChange, id, labelledBy, describedBy, invalid }: {
  field: DashboardField
  value: unknown
  disabled: boolean
  onChange(value: TableValue): void
  id: string
  labelledBy: string
  describedBy?: string | undefined
  invalid?: boolean | undefined
}) {
  const { t } = useTranslation('dashboard')
  const toast = useDashboardToast()
  const prompt = useDashboardPrompt()
  const editorial = useContext(EditorialFields)
  const history = useListHistory<Edit>(editorial?.historyEpoch() ?? 0)
  const grid = useRef<HTMLDivElement>(null)
  const normalized = readValue(value, field.type === 'table' && !field.columns)
  const dynamic = field.columns === undefined
  const malformed = value !== undefined && value !== null && !isTableShape(value, dynamic)
  const disabled = fieldDisabled || malformed
  const columns: TableColumn[] = dynamic ? normalized.columns ?? [] : fixedTableColumns(field)
  const allowedTypes = field.allowedColumnTypes ?? supportedTypes

  const commit = (next: TableValue, record = true) => {
    if (disabled) return
    if (record) history.remember({ before: structuredClone(normalized), after: structuredClone(next) })
    onChange(next)
  }
  const updateRow = (id: string, update: (row: TableRow) => TableRow) => commit({ ...normalized, rows: normalized.rows.map(row => row.id === id ? update(row) : row) })
  const updateCell = (rowId: string, columnId: string, value: JsonValue | undefined) => updateRow(rowId, row => {
    const cells = { ...row.cells }
    if (value === undefined) delete cells[columnId]
    else cells[columnId] = value
    return { ...row, cells }
  })
  const addRow = () => {
    const id = createTableRowId()
    const cells = defaultCells(columns)
    commit({ ...normalized, rows: [...normalized.rows, { id, cells }] })
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-grid-row-id="${id}"] input, [data-grid-row-id="${id}"] textarea, [data-grid-row-id="${id}"] select, [data-grid-row-id="${id}"] [role="checkbox"]`)?.focus())
  }
  const removeRow = async (row: TableRow) => {
    if (!await prompt(t => ({ title: t('editor.fields.table.removeRowTitle'), description: t('editor.fields.table.removeRowDescription'), confirmText: t('common.actions.remove'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel') }))) return
    const index = normalized.rows.findIndex(candidate => candidate.id === row.id)
    commit({ ...normalized, rows: normalized.rows.filter(candidate => candidate.id !== row.id) })
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-grid-row="${Math.max(0, index - 1)}"] input, [data-grid-row="${Math.max(0, index - 1)}"] textarea, [data-grid-row="${Math.max(0, index - 1)}"] select, [data-grid-row="${Math.max(0, index - 1)}"] button`)?.focus())
  }
  const duplicateRow = (row: TableRow) => {
    const index = normalized.rows.findIndex(candidate => candidate.id === row.id)
    const copy = { id: createTableRowId(), cells: structuredClone(row.cells) }
    const rows = [...normalized.rows]
    rows.splice(index + 1, 0, copy)
    commit({ ...normalized, rows })
  }
  const duplicateColumn = (columnIndex: number) => {
    if (!dynamic || !canAddColumn) return
    const source = columns[columnIndex]
    if (!source) return
    const copy = { ...structuredClone(source), id: createTableColumnId(), label: t('editor.fields.table.duplicateColumnLabel', { label: source.label }) }
    const nextColumns = [...columns]
    nextColumns.splice(columnIndex + 1, 0, copy)
    const rows = normalized.rows.map(row => ({ ...row, cells: Object.hasOwn(row.cells, source.id)
      ? { ...row.cells, [copy.id]: row.cells[source.id]! }
      : { ...row.cells } }))
    commit({ ...normalized, columns: nextColumns, rows })
  }
  const moveRow = (from: number, to: number) => commit({ ...normalized, rows: moveListItem(normalized.rows, from, to) })
  const addColumn = () => {
    if (!dynamic || columns.length >= (field.maxColumns ?? 100)) return
    const type = allowedTypes[0] ?? 'text'
    commit({ ...normalized, columns: [...columns, { id: createTableColumnId(), label: t('editor.fields.table.newColumn'), type,
      ...(type === 'select' ? { options: [{ value: 'option-1', label: t('editor.fields.table.optionOne') }] } : {}) }] })
  }
  const updateColumn = (id: string, change: ColumnUpdate) => {
    if (!dynamic) return
    commit({ ...normalized, columns: columns.map(column => {
      if (column.id !== id) return column
      const next = { ...column } as TableColumn & Record<string, unknown>
      for (const [key, value] of Object.entries(change)) {
        if (value === undefined) delete next[key]
        else next[key] = value
      }
      return next
    }) })
  }
  const changeColumnType = (column: TableColumn, type: TableColumnType) => {
    if (!allowedTypes.includes(type)) return
    const hasValue = normalized.rows.some(row => row.cells[column.id] !== undefined && row.cells[column.id] !== null && row.cells[column.id] !== '')
    const valuesFit = normalized.rows.every(row => {
      const value = row.cells[column.id]
      if (value === undefined || value === null || value === '') return true
      const parsed = parseCell({ ...column, type }, cellText(value))
      return parsed.ok && parsed.value !== undefined && typeof parsed.value === typeof value && stable(parsed.value) === stable(value)
    })
    if (hasValue && !valuesFit) { toast.error(uiMessage('editor.fields.table.typeChangeIncompatible')); return }
    const { min: _min, max: _max, minLength: _minLength, maxLength: _maxLength, options: _options, ...base } = column
    updateColumn(column.id, { ...base, type,
      ...(type === 'number' ? { ...(column.min !== undefined ? { min: column.min } : {}), ...(column.max !== undefined ? { max: column.max } : {}) } : {}),
      ...((type === 'text' || type === 'textarea') ? { ...(column.minLength !== undefined ? { minLength: column.minLength } : {}), ...(column.maxLength !== undefined ? { maxLength: column.maxLength } : {}) } : {}),
      ...(type === 'select' ? { options: column.options?.length ? column.options : [{ value: 'option-1', label: t('editor.fields.table.optionOne') }] } : {}) })
  }
  const removeColumn = async (column: TableColumn) => {
    const hasValues = normalized.rows.some(row => Object.hasOwn(row.cells, column.id))
    const confirmed = await prompt(t => ({ title: t('editor.fields.table.removeColumnTitle'), description: hasValues ? t('editor.fields.table.removeColumnValuesDescription', { label: column.label }) : t('editor.fields.table.removeColumnDescription', { label: column.label }), confirmText: t('common.actions.remove'), confirmIcon: icons.action.delete, cancelText: t('common.actions.cancel') }))
    if (!confirmed) return
    const next = { ...normalized, columns: columns.filter(candidate => candidate.id !== column.id), rows: normalized.rows.map(row => {
      const cells = { ...row.cells }; delete cells[column.id]; return { ...row, cells }
    }) }
    commit(next)
    const targetColumn = Math.min(normalized.columns?.findIndex(candidate => candidate.id === column.id) ?? 0, columns.length - 2)
    requestAnimationFrame(() => {
      const target = targetColumn >= 0 ? grid.current?.querySelector<HTMLElement>(`[data-grid-row="0"][data-grid-column="${targetColumn}"] input, [data-grid-row="0"][data-grid-column="${targetColumn}"] textarea, [data-grid-row="0"][data-grid-column="${targetColumn}"] select, [data-grid-row="0"][data-grid-column="${targetColumn}"] button`) : null
      const focusTarget = target ?? grid.current?.querySelector<HTMLElement>('button')
      focusTarget?.focus()
    })
  }
  const moveColumn = (from: number, to: number) => {
    if (dynamic) commit({ ...normalized, columns: moveListItem(columns, from, to) })
  }
  const travel = (direction: 'undo' | 'redo') => history.travel(direction, edit => {
    const expected = direction === 'undo' ? edit.after : edit.before
    if (stable(normalized) !== stable(expected)) return false
    onChange(structuredClone(direction === 'undo' ? edit.before : edit.after))
    return true
  })
  const canAddColumn = dynamic && columns.length < (field.maxColumns ?? 100) && normalized.rows.length * (columns.length + 1) <= 10_000
  const gridColumns: DataGridColumn<TableRow>[] = columns.map((column, columnIndex) => ({
    id: column.id,
    label: column.label,
    header: <div className="grid min-w-36 gap-1.5">
      {dynamic ? <ColumnTextInput key={column.id} ariaLabel={t('editor.fields.table.columnLabel')} value={column.label} disabled={disabled}
        onCommit={label => updateColumn(column.id, { label })} className="h-7 min-w-28 border border-ui-border-base bg-ui-bg-base" />
        : <span className="px-1.5 py-1">{column.label}</span>}
      {dynamic && <div className="flex items-center gap-1">
        <select aria-label={t('editor.fields.table.columnType')} value={column.type} disabled={disabled} onChange={event => changeColumnType(column, event.target.value as TableColumnType)}
          className="h-7 min-w-24 rounded-md border border-ui-border-base bg-ui-bg-base px-1.5 text-xs text-ui-fg-base">
          {allowedTypes.map(type => <option key={type} value={type}>{t(`editor.fields.table.types.${type}`)}</option>)}
        </select>
        <label className="flex items-center gap-1 text-xs text-ui-fg-subtle">
          <Checkbox checked={column.required === true} disabled={disabled} onCheckedChange={checked => updateColumn(column.id, { required: checked === true })}
            aria-label={t('editor.fields.table.requiredColumn', { column: column.label })} />
          {t('editor.fields.table.required')}
        </label>
        <DropdownMenu>
          <DropdownMenu.Trigger asChild><IconButton type="button" size="xsmall" variant="ghost" aria-label={t('editor.fields.table.columnActions', { column: column.label })}><Icon icon={icons.control.menu} size={14} /></IconButton></DropdownMenu.Trigger>
          <DropdownMenu.Content align="start" className="grid w-72 gap-2 p-2">
            {column.type === 'number' && <div className="flex gap-2">
              <ColumnNumberInput key={`${column.id}-min`} ariaLabel={t('editor.fields.table.minimum')} value={column.min} disabled={disabled} placeholder={t('editor.fields.table.minimumPlaceholder')} onCommit={min => updateColumn(column.id, { min })} />
              <ColumnNumberInput key={`${column.id}-max`} ariaLabel={t('editor.fields.table.maximum')} value={column.max} disabled={disabled} placeholder={t('editor.fields.table.maximumPlaceholder')} onCommit={max => updateColumn(column.id, { max })} />
            </div>}
            {(column.type === 'text' || column.type === 'textarea') && <div className="flex gap-2">
              <ColumnNumberInput key={`${column.id}-min-length`} ariaLabel={t('editor.fields.table.minimumLength')} value={column.minLength} disabled={disabled} placeholder={t('editor.fields.table.minimumLengthPlaceholder')} onCommit={minLength => updateColumn(column.id, { minLength })} />
              <ColumnNumberInput key={`${column.id}-max-length`} ariaLabel={t('editor.fields.table.maximumLength')} value={column.maxLength} disabled={disabled} placeholder={t('editor.fields.table.maximumLengthPlaceholder')} onCommit={maxLength => updateColumn(column.id, { maxLength })} />
            </div>}
            {column.type === 'select' && <ColumnOptionsInput key={column.id} value={column.options ?? []} disabled={disabled} ariaLabel={t('editor.fields.table.selectOptions')}
              onCommit={options => updateColumn(column.id, { options })} onInvalid={() => toast.error(uiMessage('editor.fields.table.invalidOptions'))} />}
            <div className="flex gap-1">
              <Button type="button" size="sm" variant="secondary" disabled={disabled || columnIndex === 0} onClick={() => moveColumn(columnIndex, columnIndex - 1)}><Icon icon={icons.control.moveUp} size={14} />{t('editor.fields.table.moveColumnLeft')}</Button>
              <Button type="button" size="sm" variant="secondary" disabled={disabled || columnIndex === columns.length - 1} onClick={() => moveColumn(columnIndex, columnIndex + 1)}><Icon icon={icons.control.moveDown} size={14} />{t('editor.fields.table.moveColumnRight')}</Button>
              <Button type="button" size="sm" variant="secondary" disabled={disabled || !canAddColumn} onClick={() => duplicateColumn(columnIndex)}><Icon icon={icons.action.duplicate} size={14} />{t('editor.fields.table.duplicateColumn')}</Button>
              <Button type="button" size="sm" variant="destructive" disabled={disabled} onClick={() => void removeColumn(column)}><Icon icon={icons.action.delete} size={14} />{t('common.actions.remove')}</Button>
            </div>
          </DropdownMenu.Content>
        </DropdownMenu>
      </div>}
    </div>,
    renderCell: (row, rowIndex, gridColumn) => <TableCellEditor key={`${row.id}:${column.id}`} column={column} ariaLabel={t('editor.fields.table.cellLabel', { row: rowIndex + 1, column: column.label })} value={row.cells[column.id]} disabled={disabled}
      onCommit={value => updateCell(row.id, column.id, value)} />,
    copyCell: row => cellText(row.cells[column.id]),
  }))
  const paste = (rowIndex: number, columnIndex: number, values: readonly (readonly string[])[]) => {
    if (disabled) return
    if (values.reduce((count, row) => count + row.length, 0) > 10_000 || rowIndex + values.length > (field.maxRows ?? 1000) || columnIndex + Math.max(...values.map(row => row.length)) > columns.length) {
      toast.error(uiMessage('editor.fields.table.pasteOutOfBounds')); return
    }
    const rows = normalized.rows.map(row => ({ ...row, cells: { ...row.cells } }))
    const additions: TableRow[] = []
    for (let y = 0; y < values.length; y++) {
      let row = rows[rowIndex + y]
      if (!row) { row = { id: createTableRowId(), cells: defaultCells(columns) }; additions.push(row) }
      for (let x = 0; x < values[y]!.length; x++) {
        const column = columns[columnIndex + x]
        if (!column) { toast.error(uiMessage('editor.fields.table.pasteOutOfBounds')); return }
        const parsed = parseCell(column, values[y]![x]!)
        if (!parsed.ok) { toast.error(uiMessage('editor.fields.table.pasteInvalid', { row: rowIndex + y + 1, column: column.label })); return }
        if (parsed.value === undefined) delete row.cells[column.id]
        else row.cells[column.id] = parsed.value
      }
    }
    commit({ ...normalized, rows: [...rows, ...additions] })
  }
  const canAddRow = normalized.rows.length < (field.maxRows ?? 1000) && (normalized.rows.length + 1) * columns.length <= 10_000
  return <div ref={grid} id={id} role="group" aria-labelledby={labelledBy} aria-describedby={describedBy} aria-invalid={invalid}
    className="grid min-w-0 gap-2" data-editorial-control>
    {malformed && <p role="alert" className="text-xs text-ui-fg-error">{t('editor.fields.table.invalidStructure')}</p>}
    <DataGrid label={field.label ?? field.name} rows={normalized.rows} columns={gridColumns} rowActionsLabel={t('editor.fields.table.rowActions')} onPaste={paste}
      onClipboardLimit={() => toast.error(uiMessage('editor.fields.table.clipboardLimit'))}
      rowActions={(row, index) => <div className="flex items-center gap-0.5">
        <IconButton type="button" size="xsmall" variant="ghost" aria-label={t('editor.fields.table.moveRowUp')} disabled={disabled || index === 0} onClick={() => moveRow(index, index - 1)}><Icon icon={icons.control.moveUp} size={14} /></IconButton>
        <IconButton type="button" size="xsmall" variant="ghost" aria-label={t('editor.fields.table.moveRowDown')} disabled={disabled || index === normalized.rows.length - 1} onClick={() => moveRow(index, index + 1)}><Icon icon={icons.control.moveDown} size={14} /></IconButton>
        <IconButton type="button" size="xsmall" variant="ghost" aria-label={t('common.actions.duplicate')} disabled={disabled} onClick={() => duplicateRow(row)}><Icon icon={icons.action.duplicate} size={14} /></IconButton>
        <IconButton type="button" size="xsmall" variant="ghost" aria-label={t('common.actions.remove')} disabled={disabled} onClick={() => void removeRow(row)}><Icon icon={icons.action.delete} size={14} /></IconButton>
      </div>} />
    {!columns.length && <p className="px-2 py-4 text-center text-sm text-ui-fg-subtle">{t('editor.fields.table.empty')}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={disabled || !canAddRow} onClick={addRow}>+ {t('editor.fields.table.addRow')}</Button>
      {dynamic && <Button type="button" variant="secondary" size="sm" disabled={disabled || !canAddColumn} onClick={addColumn}>+ {t('editor.fields.table.addColumn')}</Button>}
      <span className="ms-auto text-xs text-ui-fg-subtle">{t('editor.fields.table.counts', { rows: normalized.rows.length, columns: columns.length })}</span>
      <Button type="button" variant="ghost" size="sm" disabled={disabled || !history.canUndo} onClick={() => travel('undo')}>{t('common.actions.undo')}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={disabled || !history.canRedo} onClick={() => travel('redo')}>{t('common.actions.redo')}</Button>
    </div>
  </div>
}

export function validateTableInput(field: DashboardField, value: unknown, requiredMessage: (row: number, column: string) => string, requiredTableMessage: () => string): true | string {
  if (value === undefined || value === null) return field.required ? requiredTableMessage() : true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Table value must be an object.'
  const record = value as Record<string, unknown>
  const dynamic = field.columns === undefined
  if (Object.keys(record).some(key => dynamic ? key !== 'columns' && key !== 'rows' : key !== 'rows')) return 'Table has unsupported properties.'
  if (!Array.isArray(record.rows)) return 'Table rows must be a list.'
  const rows = record.rows as { id?: unknown; cells?: unknown }[]
  if (rows.length > (field.maxRows ?? 1000)) return `Table exceeds the ${field.maxRows ?? 1000} row limit.`
  const columns = dynamic
    ? Array.isArray(record.columns) ? record.columns as TableColumn[] : []
    : fixedTableColumns(field)
  if (columns.length > (field.maxColumns ?? 100)) return `Table exceeds the ${field.maxColumns ?? 100} column limit.`
  if (rows.length * columns.length > 10_000) return 'Table exceeds the 10,000 cell limit.'
  if (dynamic && !Array.isArray(record.columns)) return 'Dynamic table columns must be a list.'
  const identifiers = new Set<string>()
  for (const [index, column] of columns.entries()) {
    if (!column || typeof column !== 'object' || Array.isArray(column)) return `Column ${index + 1} has invalid configuration.`
    if (dynamic && Object.keys(column).some(key => !['id', 'label', 'type', 'required', 'min', 'max', 'minLength', 'maxLength', 'options'].includes(key))) return `Column ${index + 1} has unsupported settings.`
    if (!column || typeof column.id !== 'string' || (dynamic ? !/^col_[0-9a-hjkmnp-tv-z]{26}$/.test(column.id) : !/^[A-Za-z][A-Za-z0-9_]*$/.test(column.id)) || identifiers.has(column.id)) return `Column ${index + 1} has an invalid or duplicate identity.`
    identifiers.add(column.id)
    if (!supportedTypes.includes(column.type) || field.allowedColumnTypes && !field.allowedColumnTypes.includes(column.type)) return `Column ${column.label || index + 1} has an unsupported type.`
    if (typeof column.label !== 'string' || !column.label.trim() || column.label.length > 120) return `Column ${index + 1} needs a label of at most 120 characters.`
    if (column.required !== undefined && typeof column.required !== 'boolean') return `Column ${column.label} has invalid required settings.`
    if (column.min !== undefined && (column.type !== 'number' || !Number.isFinite(column.min)) ||
        column.max !== undefined && (column.type !== 'number' || !Number.isFinite(column.max)) ||
        column.min !== undefined && column.max !== undefined && column.min > column.max) return `Column ${column.label} has invalid numeric limits.`
    if (column.minLength !== undefined && (!['text', 'textarea'].includes(column.type) || !Number.isSafeInteger(column.minLength) || column.minLength < 0) ||
        column.maxLength !== undefined && (!['text', 'textarea'].includes(column.type) || !Number.isSafeInteger(column.maxLength) || column.maxLength < 0) ||
        column.minLength !== undefined && column.maxLength !== undefined && column.minLength > column.maxLength) return `Column ${column.label} has invalid text limits.`
    if (column.type === 'select') {
      const options = column.options
      if (!Array.isArray(options) || !options.length || options.length > 100 || options.some(option => !option.value.trim() || !option.label.trim()) || new Set(options.map(option => option.value)).size !== options.length) return `Column ${column.label} needs valid select options.`
    } else if (column.options !== undefined) return `Column ${column.label} has options for a non-select type.`
  }
  const rowIds = new Set<string>()
  for (const [rowIndex, row] of rows.entries()) {
    if (!row || typeof row !== 'object' || !row.cells || typeof row.cells !== 'object' || Array.isArray(row.cells)) return `Row ${rowIndex + 1} has invalid cells.`
    if (Object.keys(row).some(key => key !== 'id' && key !== 'cells')) return `Row ${rowIndex + 1} has unsupported properties.`
    if (typeof row.id !== 'string' || !/^row_[0-9a-hjkmnp-tv-z]{26}$/.test(row.id)) return `Row ${rowIndex + 1} has an invalid identity.`
    if (rowIds.has(row.id)) return `Row ${rowIndex + 1} has a duplicate identity.`
    rowIds.add(row.id)
    const cells = row.cells as Record<string, unknown>
    if (Object.keys(cells).some(id => !identifiers.has(id))) return `Row ${rowIndex + 1} contains a cell for an unknown column.`
    for (const column of columns) {
      const current = cells[column.id]
      if (column.required && (current === undefined || current === null || current === '')) return requiredMessage(rowIndex + 1, column.label)
      if (current !== undefined && current !== null && current !== '') {
        const parsed = parseCell(column, cellText(current as JsonValue))
        if (!parsed.ok || parsed.value === undefined || typeof parsed.value !== typeof current || column.type === 'datetime' && (typeof current !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(current))) return `Row ${rowIndex + 1}, ${column.label}: invalid value.`
      }
    }
  }
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 2_000_000) return 'Table content exceeds the 2 MB field limit.'
  return true
}

function isTableShape(value: unknown, dynamic: boolean): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.rows) || Object.keys(record).some(key => dynamic ? key !== 'rows' && key !== 'columns' : key !== 'rows')) return false
  if (dynamic && !Array.isArray(record.columns)) return false
  const rowsValid = record.rows.every(row => row && typeof row === 'object' && !Array.isArray(row) && typeof row.id === 'string' &&
    row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells))
  const columnsValid = !dynamic || (record.columns as unknown[]).every(column => {
    if (!column || typeof column !== 'object' || Array.isArray(column)) return false
    const item = column as Record<string, unknown>
    return typeof item.id === 'string' && typeof item.label === 'string' && typeof item.type === 'string'
  })
  return rowsValid && columnsValid
}

function TableCellEditor({ column, ariaLabel, value, disabled, onCommit }: { column: TableColumn; ariaLabel: string; value: JsonValue | undefined; disabled: boolean; onCommit(value: JsonValue | undefined): void }) {
  const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value))
  const [invalid, setInvalid] = useState(false)
  const start = useRef(draft)
  useEffect(() => { const next = value === undefined || value === null ? '' : String(value); setDraft(next); start.current = next; setInvalid(false) }, [value])
  const commit = () => {
    const parsed = parseCell(column, draft)
    setInvalid(!parsed.ok)
    if (!parsed.ok) return
    onCommit(parsed.value)
    start.current = draft
  }
  const inputProps = { disabled, value: draft, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    onBlur: commit, 'aria-label': ariaLabel, 'aria-invalid': invalid || undefined, onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key === 'Escape') { event.preventDefault(); setDraft(start.current); setInvalid(false); return }
    }, className: 'h-9 w-full min-w-32 rounded-none border-0 bg-transparent px-2 py-1 text-[13px] focus-visible:bg-ui-bg-base focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ui-border-interactive' }
  if (disabled) return <div className="min-h-9 min-w-32 px-2 py-2 text-[13px]">{draft || <span className="text-ui-fg-subtle">—</span>}</div>
  if (column.type === 'checkbox') return <div className="flex h-9 min-w-32 items-center justify-center"><Checkbox checked={value === true} onCheckedChange={checked => onCommit(checked === true)} aria-label={ariaLabel} /></div>
  if (column.type === 'select') return <select value={draft} disabled={disabled} onChange={event => { setDraft(event.target.value); const parsed = parseCell(column, event.target.value); if (parsed.ok) onCommit(parsed.value) }} onBlur={commit}
    aria-label={ariaLabel} aria-invalid={invalid || undefined}
    className="h-9 min-w-32 rounded-none border-0 bg-transparent px-2 py-1 text-[13px] focus-visible:bg-ui-bg-base focus-visible:outline-2 focus-visible:outline-ui-border-interactive">
    <option value="">—</option>{(column.options ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>
  if (column.type === 'textarea') return <textarea {...inputProps} minLength={column.minLength} maxLength={column.maxLength} rows={1} className={`${inputProps.className} min-h-9 resize-y`} />
  const type = column.type === 'number' ? 'number' : column.type === 'date' ? 'date' : column.type === 'datetime' ? 'datetime-local' : 'text'
  return <Input {...inputProps} value={column.type === 'datetime' ? toLocalDateTime(draft) : draft} type={type} min={column.min} max={column.max} minLength={column.minLength} maxLength={column.maxLength}
    onChange={event => { const next = event.target.value; setDraft(column.type === 'datetime' && next ? new Date(next).toISOString() : next) }} />
}

function readValue(value: unknown, dynamic: boolean): TableValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return dynamic ? { columns: [], rows: [] } : { rows: [] }
  const record = value as Record<string, unknown>
  const rows = Array.isArray(record.rows) ? record.rows.flatMap(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return []
    const item = row as Record<string, unknown>
    if (typeof item.id !== 'string' || !item.cells || typeof item.cells !== 'object' || Array.isArray(item.cells)) return []
    return [{ id: item.id, cells: item.cells as Record<string, JsonValue> }]
  }) : []
  const columns = Array.isArray(record.columns) ? record.columns.flatMap(column => {
    if (!column || typeof column !== 'object' || Array.isArray(column)) return []
    const item = column as Record<string, unknown>
    if (typeof item.id !== 'string' || typeof item.label !== 'string' || typeof item.type !== 'string') return []
    return [{ id: item.id, label: item.label, type: item.type as TableColumnType, required: item.required === true,
      ...(typeof item.min === 'number' ? { min: item.min } : {}), ...(typeof item.max === 'number' ? { max: item.max } : {}),
      ...(typeof item.minLength === 'number' ? { minLength: item.minLength } : {}), ...(typeof item.maxLength === 'number' ? { maxLength: item.maxLength } : {}),
      ...(Array.isArray(item.options) ? { options: item.options as { value: string; label: string }[] } : {}) }]
  }) : undefined
  return { ...(dynamic ? { columns: columns ?? [] } : {}), rows }
}

function fixedTableColumns(field: DashboardField): TableColumn[] {
  return (field.columns ?? []).map(column => ({
    id: column.name, label: column.label ?? column.name, type: column.type as TableColumnType,
    ...(column.required ? { required: true } : {}),
    ...(column.defaultValue !== undefined ? { defaultValue: column.defaultValue } : {}),
    ...(column.min !== undefined ? { min: column.min } : {}), ...(column.max !== undefined ? { max: column.max } : {}),
    ...(column.minLength !== undefined ? { minLength: column.minLength } : {}), ...(column.maxLength !== undefined ? { maxLength: column.maxLength } : {}),
    ...(column.options ? { options: column.options.map(option => ({ value: option.value, label: option.label })) } : {}),
  }))
}

function parseCell(column: TableColumn, raw: string): { ok: true; value: JsonValue | undefined } | { ok: false } {
  if (!raw) return { ok: true, value: undefined }
  if (column.type === 'number') {
    const value = Number(raw)
    return Number.isFinite(value) && (column.min === undefined || value >= column.min) && (column.max === undefined || value <= column.max) ? { ok: true, value } : { ok: false }
  }
  if (column.type === 'checkbox') return raw === 'true' || raw === 'false' ? { ok: true, value: raw === 'true' } : { ok: false }
  if (column.type === 'select' && !column.options?.some(option => option.value === raw)) return { ok: false }
  if (column.type === 'date' && !isCalendarDate(raw)) return { ok: false }
  if (column.type === 'datetime') {
    const date = new Date(raw)
    if (!Number.isFinite(date.getTime())) return { ok: false }
    return { ok: true, value: date.toISOString() }
  }
  if (column.type === 'link' && !isSafeRichTextUrl(raw)) return { ok: false }
  if ((column.type === 'text' || column.type === 'textarea') && (column.minLength !== undefined && raw.length < column.minLength || column.maxLength !== undefined && raw.length > column.maxLength)) return { ok: false }
  return { ok: true, value: raw }
}

function cellText(value: JsonValue | undefined): string { return value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value) }
function numberOrUndefined(value: string) { return value === '' ? undefined : Number.isFinite(Number(value)) ? Number(value) : undefined }
function parseOptions(value: string): { value: string; label: string }[] | undefined {
  const options = value.split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const separator = part.indexOf('=')
    return separator > 0 ? { value: part.slice(0, separator).trim(), label: part.slice(separator + 1).trim() } : undefined
  })
  if (!options.length || options.some(option => !option?.value || !option.label) || new Set(options.map(option => option!.value)).size !== options.length) return undefined
  return options as { value: string; label: string }[]
}
function stable(value: unknown) { return JSON.stringify(value) }
function defaultCells(columns: readonly TableColumn[]): Record<string, JsonValue> {
  return Object.fromEntries(columns.flatMap(column => column.defaultValue === undefined ? [] : [[column.id, column.defaultValue]]))
}
function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function ColumnTextInput({ value, ariaLabel, disabled, className, onCommit }: { value: string; ariaLabel: string; disabled: boolean; className?: string; onCommit(value: string): void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return <Input aria-label={ariaLabel} value={draft} maxLength={120} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={() => {
    if (draft.trim()) onCommit(draft.trim())
    else setDraft(value)
  }} className={className} />
}
function ColumnNumberInput({ value, ariaLabel, disabled, placeholder, onCommit }: { value: number | undefined; ariaLabel: string; disabled: boolean; placeholder: string; onCommit(value: number | undefined): void }) {
  const [draft, setDraft] = useState(value === undefined ? '' : String(value))
  useEffect(() => setDraft(value === undefined ? '' : String(value)), [value])
  return <Input type="number" aria-label={ariaLabel} value={draft} disabled={disabled} placeholder={placeholder} onChange={event => setDraft(event.target.value)}
    onBlur={() => onCommit(numberOrUndefined(draft))} className="h-7 w-16 border border-ui-border-base bg-ui-bg-base" />
}
function ColumnOptionsInput({ value, ariaLabel, disabled, onCommit, onInvalid }: { value: readonly { value: string; label: string }[]; ariaLabel: string; disabled: boolean; onCommit(value: { value: string; label: string }[]): void; onInvalid(): void }) {
  const serialize = (options: readonly { value: string; label: string }[]) => options.map(option => `${option.value}=${option.label}`).join(', ')
  const [draft, setDraft] = useState(serialize(value))
  useEffect(() => setDraft(serialize(value)), [value])
  return <Input aria-label={ariaLabel} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={() => {
    const options = parseOptions(draft)
    if (options) onCommit(options)
    else onInvalid()
  }} className="h-7 min-w-36 border border-ui-border-base bg-ui-bg-base" />
}
function toLocalDateTime(value: string) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
