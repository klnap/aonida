import { fieldContext } from './form-hooks.js'
import { useEditorView, useEditorInstance, useIssues, useSelection, type EditorValues, type EditorIssue } from './editor-form.js'
import type { DeepKeys as Path, DeepValue as PathValue } from '@tanstack/react-form'
import { createContext, useContext, type Context } from 'react'
import type { DashboardDocument, DashboardField, DashboardFindResult, DashboardModel } from 'aonida/contracts/dashboard'

export interface ListViewState {
  model: DashboardModel
  result: DashboardFindResult
  page: number
  setPageSize?(size: number): void
  setPage(page: number): void
  filters: Readonly<Record<string, string>>
  setFilters(filters: Record<string, string>): void
  selection: readonly string[]
  setSelection(ids: readonly string[]): void
  refreshing: boolean
  refresh(): Promise<void>
}

export interface DetailViewState {
  title?: string | undefined
  model: DashboardModel
  document: DashboardDocument | null | undefined
  refresh(): void | Promise<void>
}

export interface FormState {
  model: DashboardModel
  fieldPath?(name: string): string
  dirty: boolean
  readOnly: boolean
  locked: boolean
  submit(): Promise<void>
}

export const ListState = createContext<ListViewState | null>(null)
export const DetailState = createContext<DetailViewState | null>(null)
export function useActiveField() {
  const active = useContext(fieldContext)
  if (!active || !('presentation' in active)) return undefined
  return active.presentation as { field: DashboardField; disabled: boolean }
}

function useRequiredEditor() {
  const view = useEditorView()
  if (!view) throw new Error('A parent editor is required.')
  return view
}

function useRequired<T>(context: Context<T | null>, name: string) {
  const state = useContext(context)
  if (!state) throw new Error(name + ' requires a parent view')
  return state
}

export function useListView() { return useRequired(ListState, 'useListView') }
export function useDetailView() { return useRequired(DetailState, 'useDetailView') }

export function useForm<T extends EditorValues = EditorValues>() {
  const state = useRequiredEditor()
  const { control } = useEditorInstance()
  const values = useSelection({ control })
  const { errors } = useIssues({ control })
  return { ...state, values, errors }
}

export function useField<T extends EditorValues = EditorValues, K extends Path<T> = Path<T>>(name: K): {
  value: PathValue<T, K>
  error: EditorIssue | undefined
  required: boolean
  readOnly: boolean
  locked: boolean
  setValue(next: PathValue<T, K>): void
} {
  const state = useRequiredEditor()
  const active = useActiveField()
  const { control, inspect, write } = useEditorInstance()
  const local = active && (active.field.name === name || active.field.name.endsWith('.' + name)) ? active : undefined
  const path = (local?.field.name ?? state.fieldPath?.(name) ?? name) as K
  const value = useSelection({ control, name: path }) as PathValue<T, K>
  useIssues({ control, name: path, exact: true })
  const error = inspect(path).error
  const field = local?.field ?? state.model.fields.find(item => item.name === name)
  if (!field) throw new Error('Unknown form field ' + name)
  // Conditional fields are writable only inside their evaluated renderer.
  const readOnly = state.readOnly || state.locked || !!local?.disabled ||
    !!field.readOnly || !!field.admin?.hidden || field.admin?.readOnly === true ||
    (!local && !!(field.admin?.condition || field.admin?.readOnly))
  return {
    value, error, required: !!field.required, readOnly, locked: state.locked,
    setValue(next: PathValue<T, K>) {
      if (!readOnly) write(path, next)
    },
  }
}
