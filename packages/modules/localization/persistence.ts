export interface ContentLocale {
  readonly code: string
  readonly label: string
  readonly direction: 'ltr' | 'rtl'
  readonly group?: string
  readonly fallback?: string
  readonly flag?: string
}

/** Persisted model locale policy. A missing persisted selection is the dynamic `all` policy. */
export type ModelLocalePolicy =
  | { readonly mode: 'all' }
  | { readonly mode: 'selected'; readonly locales: readonly string[] }

/** The database stores only explicit selections; absent models resolve to `all`. */
export interface PersistedModelLocaleSelection {
  readonly model: string
  readonly locales: readonly string[]
}

export interface ProjectLocalizationState {
  readonly initialized: boolean
  readonly projectName?: string
  readonly defaultLocale?: string
  readonly initializedAt?: string
  /** Project default used only when creating schedules without an explicit zone. */
  readonly defaultSchedulingTimeZone?: string
  readonly locales: readonly ContentLocale[]
  readonly modelLocaleSelections: readonly PersistedModelLocaleSelection[]
}

/** Low-level persistence operations for the single, database-backed project locale registry. */
export interface LocalizationDatabaseOperations {
  read(): Promise<ProjectLocalizationState>
  setDefaultSchedulingTimeZone(timeZone: string): Promise<ProjectLocalizationState>
  /** Transaction-scoped lock shared by content writes and exclusive for locale deletion. */
  lockLocale(code: string, exclusive: boolean): Promise<void>
  /** Serializes initialization and project-level locale/default changes. */
  lockConfiguration(exclusive: boolean): Promise<void>
  /** Serializes policy changes against localized writes for one stable model identity. */
  lockModelLocalePolicy(model: string, exclusive: boolean): Promise<void>
  /** Finds one stored locale identity absent from the supplied registry snapshot, if any. */
  findUnregisteredStoredLocale(registeredCodes: readonly string[]): Promise<string | undefined>
  /** Detects existing document state before treating an empty registry as a fresh installation. */
  hasPersistedDocuments(): Promise<boolean>
  /** Checks protected content/history references. Presentation preferences and old Outbox events are excluded. */
  isLocaleInUse(code: string): Promise<boolean>
  /** Finds the first explicit selected-policy dependency on a locale. */
  findModelLocalePolicyUsing(code: string): Promise<string | undefined>
  /** Finds protected data/history for a model and locale without returning content. */
  findModelLocaleUsage(model: string, locale: string): Promise<'working-content' | 'published-content' | 'revision-history' | 'editorial-comments' | 'media-associations' | undefined>
  /** Replaces an explicit Selected policy; an empty selection is invalid. */
  setModelLocaleSelection(model: string, locales: readonly string[]): Promise<void>
  /** Removes explicit selection rows, restoring dynamic All. */
  resetModelLocaleSelection(model: string): Promise<void>
  initialize(input: { readonly projectName: string; readonly defaultLocale: string; readonly locales: readonly ContentLocale[] }): Promise<void>
  register(locale: ContentLocale): Promise<void>
  update(locale: ContentLocale): Promise<void>
  setDefault(code: string): Promise<void>
  delete(code: string): Promise<void>
}
