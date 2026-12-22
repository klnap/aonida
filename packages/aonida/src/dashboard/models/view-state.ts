import { createContext, useContext, type Context } from 'react'
import { useFormContext, useFormState, useWatch, type FieldError, type FieldValues, type Path, type PathValue } from 'react-hook-form'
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
  dirty: boolean
  readOnly: boolean
  locked: boolean
  submit(): Promise<void>
}

export const ListState = createContext<ListViewState | null>(null)
export const DetailState = createContext<DetailViewState | null>(null)
export const EditorState = createContext<FormState | null>(null)
export const FieldState = createContext<{ field: DashboardField; disabled: boolean } | null>(null)

function useRequired<T>(context: Context<T | null>, name: string) {
  const state = useContext(context)
  if (!state) throw new Error(name + ' requires a parent view')
  return state
}

export function useListView() { return useRequired(ListState, 'useListView') }
export function useDetailView() { return useRequired(DetailState, 'useDetailView') }

export function useForm<T extends FieldValues = FieldValues>() {
  const state = useRequired(EditorState, 'useForm')
  const { control } = useFormContext<T>()
  const values = useWatch({ control })
  const { errors } = useFormState({ control })
  return { ...state, values, errors }
}

export function useField<T extends FieldValues = FieldValues, K extends Path<T> = Path<T>>(name: K): {
  value: PathValue<T, K>
  error: FieldError | undefined
  required: boolean
  readOnly: boolean
  locked: boolean
  setValue(next: PathValue<T, K>): void
} {
  const state = useRequired(EditorState, 'useField')
  const active = useContext(FieldState)
  const { control, getFieldState, setValue } = useFormContext<T>()
  const local = active && (active.field.name === name || active.field.name.endsWith('.' + name)) ? active : undefined
  const path = (local?.field.name ?? name) as K
  const value = useWatch({ control, name: path })
  const error = getFieldState(path, useFormState({ control, name: path })).error
  const field = local?.field ?? state.model.fields.find(item => item.name === name)
  if (!field) throw new Error('Unknown form field ' + name)
  // Conditional fields are writable only inside their evaluated renderer.
  const readOnly = state.readOnly || state.locked || !!local?.disabled ||
    !!field.readOnly || !!field.admin?.hidden || field.admin?.readOnly === true ||
    (!local && !!(field.admin?.condition || field.admin?.readOnly))
  return {
    value, error, required: !!field.required, readOnly, locked: state.locked,
    setValue(next: PathValue<T, K>) {
      if (!readOnly) setValue(path, next, { shouldDirty: true, shouldTouch: true, shouldValidate: true })
    },
  }
}
