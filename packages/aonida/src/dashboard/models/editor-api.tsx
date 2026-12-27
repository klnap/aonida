import { createContext, useContext, useRef, useSyncExternalStore, type ReactNode } from 'react'
import type { UseFormReturn, FieldValues } from 'react-hook-form'
import type { DashboardDocument, DashboardModel } from 'aonida/contracts/dashboard'

export type EditorStatus = 'loading' | 'saved' | 'dirty' | 'saving' | 'failed' | 'conflict'

export interface StandardSchemaIssue { readonly message: string; readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined }
export interface StandardSchema<T> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => { readonly value: T; readonly issues?: undefined } | { readonly issues: readonly StandardSchemaIssue[] } | Promise<{ readonly value: T; readonly issues?: undefined } | { readonly issues: readonly StandardSchemaIssue[] }>
  }
}

export interface EditorForm<T extends FieldValues = FieldValues> {
  readonly store: UseFormReturn<T, unknown>
  validate<Output>(schema: StandardSchema<Output>): Promise<{ readonly values?: Output; readonly errors?: readonly StandardSchemaIssue[] }>
}

export interface EditorSnapshot<T extends FieldValues = FieldValues> {
  readonly id: string
  readonly model: DashboardModel
  readonly locale?: string | undefined
  readonly status: EditorStatus
  readonly version: number
  readonly document?: DashboardDocument | null | undefined
  readonly form: EditorForm<T>
  readonly isDirty: boolean
  readonly isValid: boolean
  readonly isSaving: boolean
  readonly isPublishing: boolean
  readonly canSave: boolean
  readonly canPublish: boolean
  readonly canUnpublish: boolean
  readonly canDiscardDraft: boolean
  readonly canDelete: boolean
  readonly canDuplicate: boolean
  readonly canRestore: boolean
  save(): Promise<DashboardDocument>
  publish(): Promise<boolean>
  unpublish(): Promise<void>
  discardDraft(): Promise<void>
  duplicate(): Promise<void>
  delete(): Promise<void>
  restore(revisionId: string): Promise<void>
}

export type EditorActions = Pick<EditorSnapshot, 'save' | 'publish' | 'unpublish' | 'discardDraft' | 'duplicate' | 'delete' | 'restore'>

/** A tiny immutable snapshot store. The editor's existing RHF instance remains its only value store. */
export class EditorStore<T extends FieldValues = FieldValues> {
  #snapshot: EditorSnapshot<T>
  #listeners = new Set<() => void>()

  constructor(initial: EditorSnapshot<T>) { this.#snapshot = initial }
  getSnapshot = (): EditorSnapshot<T> => this.#snapshot
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => this.#listeners.delete(listener) }
  update(next: Partial<EditorSnapshot<T>>): void {
    const updated = { ...this.#snapshot, ...next }
    if (Object.keys(next).every(key => Object.is(updated[key as keyof EditorSnapshot<T>], this.#snapshot[key as keyof EditorSnapshot<T>]))) return
    this.#snapshot = updated
    for (const listener of this.#listeners) listener()
  }
}

const EditorContext = createContext<EditorStore | null>(null)

export function EditorProvider({ store, children }: { readonly store: EditorStore; readonly children?: ReactNode }) {
  return <EditorContext.Provider value={store}>{children}</EditorContext.Provider>
}

/** Select a single editor value to avoid rerendering when unrelated status changes. */
export function useEditor(): EditorSnapshot
export function useEditor<S>(selector: (editor: EditorSnapshot) => S): S
export function useEditor<S>(selector?: (editor: EditorSnapshot) => S): EditorSnapshot | S {
  const store = useContext(EditorContext)
  if (!store) throw new Error('useEditor must be used inside an EditorProvider')
  const cache = useRef<{ snapshot: EditorSnapshot; selector?: (editor: EditorSnapshot) => S; selection: EditorSnapshot | S } | undefined>(undefined)
  const getSelection = () => {
    const snapshot = store.getSnapshot()
    if (!selector) return snapshot
    if (cache.current?.snapshot === snapshot && cache.current.selector === selector) return cache.current.selection
    const selection = selector(snapshot)
    if (cache.current && Object.is(cache.current.selection, selection)) {
      cache.current = { snapshot, selector, selection: cache.current.selection }
      return cache.current.selection
    }
    cache.current = { snapshot, selector, selection }
    return selection
  }
  return useSyncExternalStore(store.subscribe, getSelection, getSelection)
}

/** Standard Schema validation adapter usable with Zod 4 and TanStack Form without another state store. */
export async function validateStandardSchema<T>(schema: StandardSchema<T>, value: unknown): Promise<{ readonly values?: T; readonly errors?: readonly StandardSchemaIssue[] }> {
  const result = await schema['~standard'].validate(value)
  return 'issues' in result && result.issues
    ? { errors: result.issues }
    : { values: result.value }
}
