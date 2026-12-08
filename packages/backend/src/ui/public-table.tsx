import { useId, type ComponentPropsWithoutRef } from 'react'
import type { DynamicTableColumn, DynamicTableValue, JsonValue, PublicTableColumn } from '@aonida/sdk/contracts'

export interface StructuredTableValue {
  readonly columns?: readonly (DynamicTableColumn | PublicTableColumn)[]
  readonly rows: readonly { readonly id: string; readonly cells: Readonly<Record<string, JsonValue>> }[]
}

export interface StructuredTableProps extends Pick<ComponentPropsWithoutRef<'table'>, 'className' | 'id' | 'aria-label' | 'aria-labelledby'> {
  readonly data: StructuredTableValue | null | undefined
  /** Required for developer-defined tables. Dynamic table definitions are carried by data.columns. */
  readonly columns?: readonly PublicTableColumn[]
  readonly empty?: ComponentPropsWithoutRef<'table'>['children']
  readonly booleanLabels?: { readonly true: string; readonly false: string }
}

/** Render the provider-independent Content API table value as semantic HTML. */
export function StructuredTable({ data, columns: fixedColumns, empty = null, booleanLabels = { true: 'Yes', false: 'No' }, ...props }: StructuredTableProps) {
  const instanceId = useId()
  if (!data) return null
  const columns = fixedColumns ?? data.columns?.map(column => 'name' in column ? column : ({ ...column, name: column.id,
    dataType: column.type === 'number' ? 'number' : column.type === 'checkbox' ? 'boolean' : 'string', required: column.required === true }))
  if (!columns?.length) return <>{empty}</>
  return <table {...props}>
    <thead><tr>{columns.map(column => <th key={column.name} id={`${instanceId}-heading-${column.name}`} scope="col">{column.label}</th>)}</tr></thead>
    <tbody>{data.rows.map(row => <tr key={row.id}>{columns.map(column => {
      const value = row.cells[column.name]
      const rendered = typeof value === 'boolean' ? value ? booleanLabels.true : booleanLabels.false
        : value === null || value === undefined ? '' : typeof value === 'string' || typeof value === 'number' ? String(value) : ''
      return <td key={column.name} headers={`${instanceId}-heading-${column.name}`}>{rendered}</td>
    })}</tr>)}</tbody>
  </table>
}
