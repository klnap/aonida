import { isNotificationTransport } from '@aonida/modules/browser'
declare const __AONIDA_API_PATH__: string
import type { FilterExpression } from 'aonida/contracts/dashboard'
import type { TranslationSuggestion } from '@aonida/modules/browser'
import { DashboardAuthRequiredError } from 'aonida/contracts/dashboard'
import type { ManagementApplicationListResponse, ManagementCredential, ManagementCredentialCreateInput, ManagementCredentialCreateResponse, ManagementCredentialListResponse, ManagementCredentialRotateResponse, ManagementCredentialUpdateInput, ManagementCredentialUpdateResponse } from '@aonida/modules/browser'
import type { DashboardJobExecution as JobExecution, DashboardJobSchedule as JobSchedule, DashboardJobScheduleInput as JobScheduleInput, DashboardJobStatus as JobStatus, AuthenticationState } from 'aonida/contracts/dashboard'
import type { DashboardPublicationSchedule, DashboardPublicationScheduleInput } from 'aonida/contracts/dashboard'
import type { DashboardCalendarEvent, DashboardContentRelease, DashboardContentReleaseEntry } from 'aonida/contracts/dashboard'
import type { DiagnosticCheck, DevelopmentDiagnosticStatus } from 'aonida/contracts/dashboard'
import type { LayoutPreference, LayoutPreferenceState, StoredLayoutPreference } from 'aonida/contracts/dashboard'
import type { TablePerspectives } from 'aonida/contracts/dashboard'
import type { StoredTablePerspectives } from 'aonida/contracts/dashboard'
import type { QueryPlaygroundData, PresetLibrary } from '@aonida/modules/browser'
import type { ImpactInput, ImpactResult, IntegrityIssue, PurgeTrashInput, PurgeTrashResult, RestoreTrashInput, TrashEntry } from '@aonida/modules/browser'
import type { Dependency } from '@aonida/modules/browser'
import { collectionOutcomes } from 'aonida/contracts/dashboard'
import type { CollectionChange, CollectionChangePreview } from 'aonida/contracts/dashboard'
import type { MediaCatalogPage, MediaCatalogQuery, MediaDeleteResult, MediaIdentity, MediaKind, MediaRetirementReview,
  MediaRetirementRevalidation, MediaRetirementRevalidationInput, MediaRetirementConfirmationInput, MediaRetirementConfirmation, MediaUsagePage } from '@aonida/modules/browser'
import type { MediaRendition } from '@aonida/modules/media'
import type { MediaRecipe } from '@aonida/modules/media'
import type { UploadTransfer } from '@aonida/modules/browser'
import type { DashboardActivityResult, DashboardBootstrap, DashboardComparisonResult, DashboardDocumentResult, DashboardErrorBody, DashboardField, DashboardFindResult, DashboardMediaMetadata, DashboardRevision, DashboardRevisionResult, DashboardTranslationDetails } from 'aonida/contracts/dashboard'
import type { ContentLocale, ProjectLocalizationState } from '@aonida/modules/browser'
import type { ModelLocalePolicy } from '@aonida/modules/browser'
import type { ContentLocaleInput, ModelLocalePolicyEntry, ModelLocalePolicyResult } from '@aonida/modules/browser'
import type { DashboardSearchInput, DashboardSearchReferencesResponse, DashboardSearchResponse, DashboardSearchResult } from 'aonida/contracts/dashboard'
import type { HierarchySnapshot } from 'aonida/contracts/dashboard'
import type { OrderingContext, OrderingSnapshot, OrderingSourcesSnapshot } from '@aonida/modules/browser'
import type { EditorialFeedEntry, EditorialFeedMode } from '@aonida/modules/browser'
import { isDocumentId, searchModels } from 'aonida/models/identity'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { PublishAllResult } from '@aonida/modules/browser'
import { fieldValidationReasons, operationErrorReasons } from 'aonida/errors'

import type { CommentAnchor, CommentEntry, CommentHighlight, CommentIdentity, CommentPage, CommentPart, CommentScope, CommentStatus, CommentThreadView, EditorPresence } from '@aonida/modules/browser'
import type { NotificationPage, NotificationPreference, NotificationRecord, NotificationTypeInfo } from '@aonida/modules/browser'
import type { Pagination } from '@aonida/sdk/contracts'

export interface CommentCounts { total: number; fields: Record<string, number>; writable: boolean; actorId: string }
export interface DashboardIdentityOption { id: string; name: string }
export interface DocumentCoordination {
  version: number
  leases: readonly { key: string; path: readonly string[]; mine: boolean; fence?: string; expiresAt: string;
    holder?: { sameAccount: boolean; name?: string } }[]
  participants: readonly { id: string; name: string }[]
  now: string
}
export interface DocumentEditProof {
  releaseOnSave?: boolean
  clientId: string
  paths: readonly (readonly string[])[]
  fences: Readonly<Record<string, string>>
}
export interface CommentThreadResult {
  thread: CommentThreadView
  access: { actorId: string; writable: boolean }
}
export interface CommentThreadPage extends CommentPage<CommentThreadView> {
  access: { actorId: string; writable: boolean }
}
export type CommentMutationResult = { threadId?: string; commentId?: string }
export type CommentMutation = { action: 'create'; anchor: CommentAnchor; content: readonly CommentPart[] }
  | { action: 'reply'; threadId: string; content: readonly CommentPart[]; replyToCommentId?: string }
  | { action: 'edit'; threadId: string; commentId: string; version: number; content: readonly CommentPart[] }
  | { action: 'delete'; threadId: string; commentId: string; version: number }
  | { action: 'resolve' | 'reopen'; threadId: string; version: number }
  | { action: 'reattach'; threadId: string; version: number; anchor: CommentAnchor }

export interface DashboardRedirectRule {
  id: string; scopeId: string; scopeKey: string; scopeName: string; sourcePath: string; destinationPath: string; statusCode: 301 | 302; enabled: boolean
  origin: 'manual' | 'automatic'; notes?: string; createdAt: string; updatedAt: string
}
export interface DashboardRedirectScope { id: string; key: string; name: string; description?: string; createdAt: string; updatedAt: string }
export interface DashboardRedirectInput {
  scopeKey: string; sourcePath: string; destinationPath: string; statusCode: 301 | 302; enabled: boolean; notes?: string
}

export interface AdministratorInput { readonly name: string; readonly email: string; readonly password: string }
export interface AccountSession { readonly token: string; readonly current: boolean; readonly expiresAt: string; readonly userAgent: string | null; readonly ipAddress: string | null; readonly createdAt: string | null }

interface OperationChanges {
  readonly models: readonly string[]
  readonly overflow: boolean
}

function validChanges(value: unknown): value is OperationChanges {
  return isRecord(value) && typeof value.overflow === 'boolean' &&
    Array.isArray(value.models) && value.models.length <= 64 &&
    value.models.every(model => typeof model === 'string' && model.length > 0 && model.length <= 256) &&
    new Set(value.models).size === value.models.length
}

export class DashboardClient {
  /** Supply a type-only operation declaration. No server runtime is imported by the Dashboard. */
  async execute<O extends { name: string; input: { readonly _input: unknown }; output?: { readonly _output: unknown } | undefined }>(
    name: O['name'], input: O['input']['_input'], options: { idempotencyKey?: string; signal?: AbortSignal; onChanges?: (changes: OperationChanges) => void } = {},
  ): Promise<NonNullable<O['output']>['_output']> {
    if (!/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/.test(name)) throw new TypeError('Invalid operation name.')
    const response = await this.#mutation('/management/v1/operations/' + name, 'POST', { contractVersion: 1, input },
      (value): value is { result: NonNullable<O['output']>['_output']; changes?: OperationChanges } =>
        isRecord(value) && value.contractVersion === 1 && Object.hasOwn(value, 'result') &&
        (value.changes === undefined || validChanges(value.changes)),
      options.idempotencyKey === undefined ? {} : { 'Idempotency-Key': options.idempotencyKey }, options.signal)
    if (response.changes) {
      const { models, overflow } = response.changes
      options.onChanges?.({ models, overflow })
    }
    return response.result
  }

  readonly #baseUrl: string
  #uploadTransportConfigured = false

  constructor(baseUrl = (typeof __AONIDA_API_PATH__ === 'string' ? __AONIDA_API_PATH__ : '/api') + '/admin', private readonly fetcher: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)) {
    this.#baseUrl = baseUrl.replace(/\/$/, '')
  }

  get recoveryEndpoint(): string {
    const url = new URL(this.#baseUrl, window.location.origin)
    return url.origin + url.pathname
  }
  getSchedulingSettings(signal?: AbortSignal): Promise<{ defaultTimeZone: string | null }> {
    return this.#request('/management/v1/scheduling-settings', signal,
      (value): value is { defaultTimeZone: string | null } => isRecord(value) && (value.defaultTimeZone === null || isString(value.defaultTimeZone)))
  }
  getDiagnostics(signal?: AbortSignal): Promise<{ checks: readonly DiagnosticCheck[]; development?: DevelopmentDiagnosticStatus }> {
    return this.#request('/management/v1/diagnostics', signal, (value): value is { contractVersion: 1; components: { checks: DiagnosticCheck[]; development?: DevelopmentDiagnosticStatus } } =>
      isRecord(value) && value.contractVersion === 1 && isRecord(value.components) && Array.isArray(value.components.checks) && value.components.checks.every(isDiagnosticCheck) &&
      (value.components.development === undefined || isDevelopmentDiagnosticStatus(value.components.development)))
      .then(value => ({ checks: value.components.checks, ...(value.components.development ? { development: value.components.development } : {}) }))
  }
  listEditorialCalendar(input: { mine?: boolean; tags?: import('aonida/contracts/dashboard').TagFilter; from: string; to: string; model?: string; locale?: string; type?: DashboardCalendarEvent['type']; status?: DashboardCalendarEvent['status'] }, signal?: AbortSignal): Promise<{ events: readonly DashboardCalendarEvent[] }> {
    const query = new URLSearchParams({ from: input.from, to: input.to })
    for (const key of ['model', 'locale', 'type', 'status'] as const) if (input[key]) query.set(key, String(input[key]))
    if (input.mine) query.set('mine', 'true')
    if (input.tags) query.set('tags', JSON.stringify(input.tags))
    return this.#request(`/management/v1/editorial-calendar?${query}`, signal,
      (value): value is { events: readonly DashboardCalendarEvent[] } => isRecord(value) && Array.isArray(value.events) && value.events.every(isCalendarEvent))
  }
  updateSchedulingSettings(defaultTimeZone: string): Promise<{ defaultTimeZone: string | null }> {
    return this.#mutation('/management/v1/scheduling-settings', 'PUT', { defaultTimeZone },
      (value): value is { defaultTimeZone: string | null } => isRecord(value) && (value.defaultTimeZone === null || isString(value.defaultTimeZone)))
  }

  queryPlayground(signal?: AbortSignal): Promise<QueryPlaygroundData> {
    return this.#request('/query-playground', signal, (value): value is QueryPlaygroundData =>
      isRecord(value) && Array.isArray(value.presets) && Array.isArray(value.groups) && isRecord(value.schema) &&
      Array.isArray(value.schema.models) && Array.isArray(value.schema.locales))
  }

  updateQueryPlayground(action: Record<string, unknown>): Promise<PresetLibrary & { createdPresetId?: string }> {
    return this.#mutation('/query-playground', 'POST', action, (value): value is PresetLibrary & { createdPresetId?: string } =>
      isRecord(value) && Array.isArray(value.presets) && Array.isArray(value.groups) &&
      (value.createdPresetId === undefined || isString(value.createdPresetId)))
  }

  commentCounts(model: string, id: string, stage: string, signal?: AbortSignal, locale?: string): Promise<CommentCounts> {
    return this.#request(commentPath(model, id, { stage, view: 'counts', ...(locale ? { locale } : {}) }), signal, (value): value is CommentCounts =>
      isRecord(value) && isNumber(value.total) && isRecord(value.fields) && Object.values(value.fields).every(isNumber) &&
      typeof value.writable === 'boolean' && isString(value.actorId))
  }

  commentHighlights(model: string, id: string, stage: string, signal?: AbortSignal, locale?: string): Promise<readonly CommentHighlight[]> {
    return this.#request(commentPath(model, id, { stage, view: 'selections', ...(locale ? { locale } : {}) }), signal,
      (value): value is { readonly items: readonly CommentHighlight[] } =>
        isRecord(value) && Array.isArray(value.items) && value.items.every(isCommentHighlight))
      .then(result => result.items)
  }

  commentThreads(model: string, id: string, options: { stage: string; locale?: string; scope: CommentScope; status: CommentStatus; anchor?: CommentAnchor | undefined; offset: number }, signal?: AbortSignal): Promise<CommentThreadPage> {
    const { anchor, ...params } = options
    return this.#request(commentPath(model, id, { ...params, ...(anchor ? { anchor: JSON.stringify(anchor) } : {}) }), signal,
      (value): value is CommentThreadPage => isRecord(value) && isCommentPage(value) && value.items.every(isCommentThreadView) && isRecord(value.access) &&
        isString(value.access.actorId) && typeof value.access.writable === 'boolean')
  }

  commentThread(model: string, id: string, stage: string, thread: string, signal?: AbortSignal, locale?: string): Promise<CommentThreadResult> {
    return this.#request(commentPath(model, id, { stage, view: 'thread', thread, ...(locale ? { locale } : {}) }), signal,
      (value): value is CommentThreadResult => isRecord(value) && isCommentThreadView(value.thread) &&
        isRecord(value.access) && isString(value.access.actorId) && typeof value.access.writable === 'boolean')
  }

  commentReplies(model: string, id: string, stage: string, thread: string, offset: number, signal?: AbortSignal, around?: string, locale?: string): Promise<CommentPage<CommentEntry>> {
    return this.#request(commentPath(model, id, { stage, view: 'replies', thread, offset, ...(around ? { around } : {}), ...(locale ? { locale } : {}) }), signal,
      (value): value is CommentPage<CommentEntry> => isCommentPage(value) && value.items.every(isCommentEntry) &&
        (value.previous === undefined || value.previous === null || isNumber(value.previous)))
  }

  mentionSuggestions(model: string, id: string, stage: string, anchor: CommentAnchor, q: string, signal?: AbortSignal, locale?: string): Promise<readonly CommentIdentity[]> {
    return this.#request(commentPath(model, id, { stage, view: 'mentions', anchor: JSON.stringify(anchor), q, ...(locale ? { locale } : {}) }), signal,
      (value): value is { people: readonly CommentIdentity[] } =>
        isRecord(value) && Array.isArray(value.people) && value.people.every(isCommentIdentity)).then(result => result.people)
  }

  changeComment(model: string, id: string, stage: string, mutation: CommentMutation, locale?: string): Promise<CommentMutationResult> {
    return this.#mutation(commentPath(model, id, { stage, ...(locale ? { locale } : {}) }), 'POST', mutation,
      (value): value is { ok: true } & CommentMutationResult => isRecord(value) && value.ok === true &&
        (value.threadId === undefined || isString(value.threadId)) && (value.commentId === undefined || isString(value.commentId)) )
  }

  editorPresence(model: string, id: string, locale: string | undefined, signal?: AbortSignal): Promise<readonly EditorPresence[]> {
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/presence${query}`, signal,
      (value): value is { readonly items: readonly EditorPresence[] } => isRecord(value) && Array.isArray(value.items) && value.items.every(isEditorPresence))
      .then(value => value.items)
  }

  heartbeatEditorPresence(model: string, id: string, input: { readonly clientId: string; readonly locale: string | null; readonly fieldPath?: readonly string[] | null }): Promise<void> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/presence`, 'POST', input,
      (value): value is { readonly ok: true } => isRecord(value) && value.ok === true).then(() => undefined)
  }

  leaveEditorPresence(model: string, id: string, clientId: string, locale: string | null): Promise<void> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/presence`, 'DELETE', { clientId, locale },
      (value): value is { readonly ok: true } => isRecord(value) && value.ok === true).then(() => undefined)
  }

  coordinateDocument(model: string, id: string, input: { clientId: string; locale?: string; action: 'sync' | 'acquire' | 'release' | 'leave'; paths?: readonly (readonly string[])[]; fences?: Readonly<Record<string, string>> }, signal?: AbortSignal): Promise<DocumentCoordination> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/coordination`, 'POST', input,
      (value): value is DocumentCoordination => isRecord(value) && isNumber(value.version) &&
        Array.isArray(value.leases) && value.leases.every(item => isRecord(item) && isString(item.key) && Array.isArray(item.path) &&
          item.path.every(isString) && typeof item.mine === 'boolean' &&
          (item.fence === undefined || isString(item.fence)) && isString(item.expiresAt) &&
          (item.holder === undefined || isRecord(item.holder) && typeof item.holder.sameAccount === 'boolean' &&
            (item.holder.name === undefined || isString(item.holder.name)))) &&
        Array.isArray(value.participants) && value.participants.every(item => isRecord(item) && isString(item.id) && isString(item.name)) && isString(value.now), {}, signal, input.action === 'release')
  }

  notifications(options: { category?: string; type?: string; unread?: boolean; cursor?: string; limit?: number } = {}, signal?: AbortSignal): Promise<NotificationPage> {
    const params = new URLSearchParams()
    if (options.category) params.set('category', options.category)
    if (options.type) params.set('type', options.type)
    if (options.unread) params.set('unread', 'true')
    if (options.cursor) params.set('cursor', options.cursor)
    if (options.limit) params.set('limit', String(options.limit))
    return this.#request(`/notifications${params.size ? `?${params}` : ''}`, signal, isNotificationPage)
  }

  notificationTypes(signal?: AbortSignal): Promise<{ types: readonly NotificationTypeInfo[]; categories: readonly string[] }> {
    return this.#request('/notifications/types', signal, (value): value is { types: readonly NotificationTypeInfo[]; categories: readonly string[] } =>
      isRecord(value) && Array.isArray(value.types) && value.types.every(isNotificationTypeInfo) && Array.isArray(value.categories) && value.categories.every(isString))
  }

  notification(id: string): Promise<{ item: NotificationRecord }> {
    return this.#request(`/notifications/${encodeURIComponent(id)}`, undefined,
      (value): value is { item: NotificationRecord } => isRecord(value) && isNotificationRecord(value.item) && value.item.id === id)
  }

  updateNotificationReadState(input: { action: 'read' | 'unread'; ids: readonly string[] } | { action: 'allRead' }): Promise<{ changed: number }> {
    return this.#mutation('/notifications/read-state', 'POST', input, (value): value is { changed: number } => isRecord(value) && isNumber(value.changed))
  }

  notificationPreferences(signal?: AbortSignal): Promise<{ preferences: readonly NotificationPreference[] }> {
    return this.#request('/notification-preferences', signal, (value): value is { preferences: readonly NotificationPreference[] } =>
      isRecord(value) && Array.isArray(value.preferences) && value.preferences.every(isNotificationPreference))
  }

  saveNotificationPreferences(preferences: readonly NotificationPreference[]): Promise<{ ok: true }> {
    return this.#mutation('/notification-preferences', 'PUT', { preferences }, (value): value is { ok: true } => isRecord(value) && value.ok === true)
  }

  previewImpact(input: ImpactInput, signal?: AbortSignal): Promise<ImpactResult> {
    return this.#request(integrityPath(input.model, input.id, { view: 'impact', operation: input.operation, locale: input.locale, shared: input.includeShared }), signal,
      (value): value is ImpactResult => isRecord(value) && ['ready', 'warnings', 'blocked', 'unavailable'].includes(String(value.status)) &&
        isString(value.token) && (value.permanentDeletion === undefined || isPurgeHistory(value.permanentDeletion)) &&
        (value.version === undefined || isNumber(value.version)) && typeof value.sharedImpact === 'boolean' && Array.isArray(value.locales) && value.locales.every(isString) &&
        Array.isArray(value.dependencies) && value.dependencies.every(isDependency) && Array.isArray(value.issues) && value.issues.every(isIntegrityIssue))
  }

  inspectDependencies(model: string, id: string, input: { stage: string; locale?: string | undefined; direction: 'incoming' | 'outgoing'; page: number }, signal?: AbortSignal) {
    return this.#request(integrityPath(model, id, { view: 'dependencies', ...input }), signal,
      (value): value is { entries: Dependency[]; complete: boolean; unsupported: boolean; hasMore: boolean } => isRecord(value) &&
        typeof value.complete === 'boolean' && typeof value.unsupported === 'boolean' && typeof value.hasMore === 'boolean' &&
        Array.isArray(value.entries) && value.entries.every(isDependency))
  }

  inspectQuality(model: string, id: string, input: { stage: string; locale?: string | undefined; workspace?: 'all' | undefined }, signal?: AbortSignal) {
    return this.#request(integrityPath(model, id, { view: 'quality', ...input }), signal,
      (value): value is { issues: IntegrityIssue[] } => isRecord(value) && Array.isArray(value.issues) && value.issues.every(isIntegrityIssue))
  }

  contentHealth(input: { model: string; stage: string; locale?: string | undefined; workspace?: 'all' | undefined; pagination: Pagination; q?: string | undefined; category?: string | undefined; severity?: string | undefined }, signal?: AbortSignal) {
    return this.#request(`/content-health?${integrityQuery(input)}`, signal,
      (value): value is { results: { id: string; title: string; issues: IntegrityIssue[]; unavailable?: true }[]; pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>; evaluated: number } =>
        isRecord(value) && isNumber(value.evaluated) && isPaginationResult(value.pagination) && Array.isArray(value.results) &&
        value.results.every(row => isRecord(row) && isString(row.id) && isString(row.title) && Array.isArray(row.issues) && row.issues.every(isIntegrityIssue)))
  }

  listTrash(input: { model?: string | undefined; q?: string | undefined; pagination: Pagination }, signal?: AbortSignal) {
    return this.#request(`/trash?${integrityQuery(input)}`, signal,
      (value): value is import('@aonida/sdk/contracts').Paginated<TrashEntry, import('@aonida/sdk/contracts').PaginationInput> => isRecord(value) && isPaginationResult(value.pagination) && Array.isArray(value.results) &&
        value.results.every(entry => isRecord(entry) && isString(entry.model) && isString(entry.id) && isString(entry.title) && isString(entry.trashedAt) &&
          Array.isArray(entry.locales) && entry.locales.every(isString) && (entry.version === undefined || isNumber(entry.version))))
  }

  async restoreTrash(input: RestoreTrashInput): Promise<boolean> {
    const { model, id, trashedAt, expectedVersion, impactToken } = input
    const result = await this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/restore-trash`, 'POST',
      { trashedAt, expectedVersion, impactToken }, (value): value is { restored: boolean } => isRecord(value) && typeof value.restored === 'boolean')
    return result.restored
  }

  purgeTrash(input: PurgeTrashInput): Promise<PurgeTrashResult> {
    const { model, id, trashedAt, expectedVersion, impactToken } = input
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/trash`, 'DELETE',
      { trashedAt, expectedVersion, impactToken }, (value): value is PurgeTrashResult => isRecord(value) &&
        value.deleted === true && value.model === model && value.id === id && isString(value.operationId))
  }

  async getBootstrap(signal?: AbortSignal): Promise<DashboardBootstrap> {
    const result = await this.#request('/bootstrap', signal, (value): value is DashboardBootstrap | { authentication: AuthenticationState; projectInitialized: boolean; setupAvailable: boolean } =>
      isAuthenticationEnvelope(value) || isBootstrap(value))
    if ('models' in result) { this.#uploadTransportConfigured = result.uploadTransport !== undefined; return result }
    throw new DashboardAuthRequiredError(result.authentication, result.projectInitialized, result.setupAvailable)
  }

  get uploadTransportConfigured(): boolean { return this.#uploadTransportConfigured }

  /** Authentication lives beside the admin API: /api/auth. Cookies are same-origin and HttpOnly; no token is stored by the browser app. */
  async #auth<T>(path: string, method: 'GET' | 'POST', body?: unknown, code?: string): Promise<T> {
    let response: Response
    try {
      response = await this.fetcher(`${this.#baseUrl.replace(/\/admin$/, '/auth')}${path}`, {
        method, headers: { accept: 'application/json', ...(code ? { 'x-aonida-login-code': code } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch { throw new DashboardRequestError(0, 'NETWORK_ERROR', 'Dashboard API is unavailable. Check that the local server is running.') }
    const payload: unknown = await response.json().catch(() => undefined)
    if (!response.ok) throw new DashboardRequestError(response.status, isRecord(payload) && isString(payload.code) ? payload.code : 'HTTP_ERROR', isRecord(payload) && isString(payload.message) ? payload.message : `HTTP ${response.status}`)
    return payload as T
  }

  signIn(email: string, password: string, code?: string): Promise<unknown> { return this.#auth('/sign-in/email', 'POST', { email, password }, code) }
  sendSignInCode(email: string, combined = false): Promise<unknown> { return this.#auth('/email-otp/send-verification-otp', 'POST', { email, type: combined ? 'email-verification' : 'sign-in' }) }
  signInWithCode(email: string, otp: string): Promise<unknown> { return this.#auth('/sign-in/email-otp', 'POST', { email, otp }) }
  signInInteractive(method: string, email?: string, otp?: string): Promise<unknown> {
    return this.#auth('/sign-in/interactive', 'POST', { method, ...(email === undefined ? {} : { email }), ...(otp === undefined ? {} : { otp }) })
  }
  signOut(): Promise<unknown> { return this.#auth('/sign-out', 'POST', {}) }
  requestPasswordReset(email: string): Promise<unknown> { return this.#auth('/request-password-reset', 'POST', { email }) }
  resetPassword(token: string, newPassword: string): Promise<unknown> { return this.#auth('/reset-password', 'POST', { token, newPassword }) }
  async acceptInvitation(input: { token: string; firstName: string; lastName: string; password: string }): Promise<void> {
    let response: Response
    try {
      response = await this.fetcher(`${this.#baseUrl.replace(/\/admin$/, '')}/invitations/accept`, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(input),
      })
    } catch { throw new DashboardRequestError(0, 'NETWORK_ERROR', 'Dashboard API is unavailable. Check that the local server is running.') }
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => undefined)
      throw new DashboardRequestError(response.status, isRecord(payload) && isString(payload.code) ? payload.code : 'HTTP_ERROR', isRecord(payload) && isString(payload.message) ? payload.message : `HTTP ${response.status}`)
    }
  }
  changePassword(currentPassword: string, newPassword: string): Promise<unknown> { return this.#auth('/change-password', 'POST', { currentPassword, newPassword, revokeOtherSessions: true }) }
  async listSessions(): Promise<readonly AccountSession[]> {
    const [sessions, current] = await Promise.all([this.#auth<unknown>('/list-sessions', 'GET'), this.#auth<unknown>('/get-session', 'GET')])
    const currentToken = isRecord(current) && isRecord(current.session) && isString(current.session.token) ? current.session.token : undefined
    return (Array.isArray(sessions) ? sessions : []).flatMap(item => isRecord(item) && isString(item.token) && isString(item.expiresAt) ? [{
      token: item.token, current: item.token === currentToken, expiresAt: item.expiresAt,
      userAgent: isString(item.userAgent) ? item.userAgent : null, ipAddress: isString(item.ipAddress) ? item.ipAddress : null, createdAt: isString(item.createdAt) ? item.createdAt : null,
    }] : [])
  }
  revokeSession(token: string, currentPassword: string): Promise<unknown> { return this.#auth('/revoke-session', 'POST', { token, currentPassword }) }
  revokeOtherSessions(currentPassword: string): Promise<unknown> { return this.#auth('/revoke-other-sessions', 'POST', { currentPassword }) }

  getTeamActivity(viewer: string, signal?: AbortSignal) {
    return this.#request('/account/team-activity', signal, (value): value is { viewer: string; people: Team } =>
      isRecord(value) && value.viewer === viewer && isTeamActivity(value.people))
  }
  avatarURL(id: string) { return this.#baseUrl + '/account/avatar/' + encodeURIComponent(id) }
  async changeAvatar(expected: string | undefined, image?: Blob, x = 0.5, y = 0.5): Promise<string | null> {
    const params = new URLSearchParams({ expected: expected ?? 'none', x: String(x), y: String(y) })
    const result = await this.#request('/account/avatar?' + params, undefined,
      (value): value is { avatar: string | null } => isRecord(value) && (value.avatar === null || isString(value.avatar)),
      image ? { method: 'POST', body: image } : { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' })
    return result.avatar
  }
  getOwnProfile(signal?: AbortSignal): Promise<AccountProfile> {
    return this.#request('/management/v1/account/profile', signal, (value): value is { contractVersion: 1; profile: AccountProfile } =>
      isRecord(value) && value.contractVersion === 1 && isAccountProfile(value.profile)).then(result => result.profile)
  }
  updateOwnProfile(input: { expectedVersion: number; firstName: string; lastName: string; profile: Readonly<Record<string, unknown>> }): Promise<AccountProfile> {
    return this.#mutation('/management/v1/account/profile', 'PUT', input,
      (value): value is { contractVersion: 1; profile: AccountProfile } => isRecord(value) && value.contractVersion === 1 && isAccountProfile(value.profile)).then(result => result.profile)
  }

  listAccessUsers(input: { query?: string; status?: 'active' | 'inactive'; roleId?: string; roleAssignment?: 'direct' | 'effective'; teamId?: string; withoutTeams?: boolean; page: number; limit: number }, signal?: AbortSignal): Promise<AccessUserList> {
    const params = new URLSearchParams({ pagination: JSON.stringify({ page: input.page, limit: input.limit, total: true }) })
    if (input.query) params.set('q', input.query)
    if (input.status) params.set('status', input.status)
    if (input.roleId) params.set('roleId', input.roleId)
    if (input.roleAssignment) params.set('roleAssignment', input.roleAssignment)
    if (input.teamId) params.set('teamId', input.teamId)
    if (input.withoutTeams) params.set('withoutTeams', 'true')
    return this.#request(`/management/v1/access/users?${params}`, signal, isAccessUserList)
  }
  fieldOptions(model: string, field: string, values: readonly unknown[], locale: string | undefined, signal: AbortSignal) {
    return this.#mutation('/models/' + encodeURIComponent(model) + '/field-options', 'POST',
      { field, values, locale }, (response): response is { options: { value: string; label: string }[] } =>
        isRecord(response) && Array.isArray(response.options) && response.options.length <= 500 &&
        response.options.every(item => isRecord(item) && typeof item.value === 'string' && typeof item.label === 'string'),
      {}, signal).then(result => result.options)
  }

  lookupActiveIdentities(model: string, field: string, query: string, signal?: AbortSignal): Promise<readonly DashboardIdentityOption[]> {
    const params = new URLSearchParams({ model, field, limit: '30' })
    if (query.trim()) params.set('q', query.trim())
    return this.#request(`/management/v1/identity-directory/users?${params}`, signal, isIdentityDirectory)
      .then(result => result.users)
  }
  listAccessRoles(signal?: AbortSignal): Promise<readonly AccessRole[]> {
    return this.#request('/management/v1/access/roles', signal, (value): value is { contractVersion: 1; roles: readonly AccessRole[] } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.roles) && value.roles.every(isAccessRole)).then(result => result.roles)
  }
  listAccessTeams(input: { query?: string; page: number; limit: number }, signal?: AbortSignal): Promise<AccessTeamList> {
    const params = new URLSearchParams({ pagination: JSON.stringify({ page: input.page, limit: input.limit, total: true }) })
    if (input.query) params.set('q', input.query)
    return this.#request(`/management/v1/access/teams?${params}`, signal, isAccessTeamList)
  }
  createAccessTeam(input: { name: string; description: string }): Promise<AccessTeam> {
    return this.#mutation('/management/v1/access/teams', 'POST', input,
      (value): value is { contractVersion: 1; team: AccessTeam } => isRecord(value) && value.contractVersion === 1 && isAccessTeam(value.team)).then(result => result.team)
  }
  updateAccessTeam(id: string, input: { name: string; description: string; expectedVersion: number }): Promise<AccessTeam> {
    return this.#mutation(`/management/v1/access/teams/${encodeURIComponent(id)}`, 'PUT', input,
      (value): value is { contractVersion: 1; team: AccessTeam } => isRecord(value) && value.contractVersion === 1 && isAccessTeam(value.team) && value.team.id === id).then(result => result.team)
  }
  deleteAccessTeam(id: string): Promise<void> {
    return this.#mutation(`/management/v1/access/teams/${encodeURIComponent(id)}`, 'DELETE', {},
      (value): value is { contractVersion: 1; deleted: true; id: string } => isRecord(value) && value.contractVersion === 1 && value.deleted === true && value.id === id).then(() => {})
  }
  listAccessTeamMembers(id: string, input: { query?: string; page: number; limit: number }, signal?: AbortSignal): Promise<AccessTeamMemberList> {
    const params = new URLSearchParams({ pagination: JSON.stringify({ page: input.page, limit: input.limit, total: true }) })
    if (input.query) params.set('q', input.query)
    return this.#request(`/management/v1/access/teams/${encodeURIComponent(id)}/members?${params}`, signal, isAccessTeamMemberList)
  }
  listAccessTeamCandidates(input: { query?: string; limit?: number } = {}, signal?: AbortSignal): Promise<readonly AccessTeamMember[]> {
    const params = new URLSearchParams({ limit: String(input.limit ?? 50) })
    if (input.query) params.set('q', input.query)
    return this.#request(`/management/v1/access/team-users?${params}`, signal, (value): value is { contractVersion: 1; users: readonly AccessTeamMember[] } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.users) && value.users.every(isAccessTeamMember)).then(result => result.users)
  }
  changeAccessTeamMembers(id: string, input: { addUserIds: readonly string[]; removeUserIds: readonly string[] }): Promise<void> {
    return this.#mutation(`/management/v1/access/teams/${encodeURIComponent(id)}/members`, 'PUT', input,
      (value): value is { contractVersion: 1; teamId: string; updated: true } => isRecord(value) && value.contractVersion === 1 && value.teamId === id && value.updated === true).then(() => {})
  }
  listAccessTeamRoles(id: string, signal?: AbortSignal): Promise<readonly AccessRole[]> {
    return this.#request(`/management/v1/access/teams/${encodeURIComponent(id)}/roles`, signal, (value): value is { contractVersion: 1; teamId: string; roles: readonly AccessRole[] } =>
      isRecord(value) && value.contractVersion === 1 && value.teamId === id && Array.isArray(value.roles) && value.roles.every(isAccessRole)).then(result => result.roles)
  }
  listAssignableTeamRoles(signal?: AbortSignal): Promise<readonly AccessRole[]> {
    return this.#request('/management/v1/access/team-role-options', signal, (value): value is { contractVersion: 1; roles: readonly AccessRole[] } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.roles) && value.roles.every(isAccessRole)).then(result => result.roles)
  }
  changeAccessTeamRoles(id: string, input: { addRoleIds: readonly string[]; removeRoleIds: readonly string[] }): Promise<void> {
    return this.#mutation(`/management/v1/access/teams/${encodeURIComponent(id)}/roles`, 'PUT', input,
      (value): value is { contractVersion: 1; teamId: string; updated: true } => isRecord(value) && value.contractVersion === 1 && value.teamId === id && value.updated === true).then(() => {})
  }
  listAccessRoleTeams(id: string, input: { query?: string; page: number; limit: number }, signal?: AbortSignal): Promise<AccessTeamList> {
    const params = new URLSearchParams({ pagination: JSON.stringify({ page: input.page, limit: input.limit, total: true }) })
    if (input.query) params.set('q', input.query)
    return this.#request(`/management/v1/access/roles/${encodeURIComponent(id)}/teams?${params}`, signal, isAccessTeamList)
  }
  listAccessUserTeams(userId: string, input: { query?: string; page: number; limit: number }, signal?: AbortSignal): Promise<AccessTeamList> {
    const params = new URLSearchParams({ pagination: JSON.stringify({ page: input.page, limit: input.limit, total: true }) })
    if (input.query) params.set('q', input.query)
    return this.#request(`/management/v1/access/users/${encodeURIComponent(userId)}/teams?${params}`, signal, isAccessTeamList)
  }
  changeAccessUserTeams(userId: string, input: { addTeamIds: readonly string[]; removeTeamIds: readonly string[] }): Promise<void> {
    return this.#mutation(`/management/v1/access/users/${encodeURIComponent(userId)}/teams`, 'PUT', input,
      (value): value is { contractVersion: 1; userId: string; updated: true } => isRecord(value) && value.contractVersion === 1 && value.userId === userId && value.updated === true).then(() => {})
  }
  listAccessPermissions(signal?: AbortSignal): Promise<readonly AccessPermission[]> {
    return this.#request('/management/v1/access/permissions', signal, (value): value is { contractVersion: 1; permissions: readonly AccessPermission[] } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.permissions) && value.permissions.every(isAccessPermission)).then(result => result.permissions)
  }
  createAccessRole(input: { name: string; description: string; permissions: readonly string[] }): Promise<AccessRole> {
    return this.#mutation('/management/v1/access/roles', 'POST', input,
      (value): value is { contractVersion: 1; role: AccessRole } => isRecord(value) && value.contractVersion === 1 && isAccessRole(value.role)).then(result => result.role)
  }
  updateAccessRole(id: string, input: { name: string; description: string; permissions: readonly string[]; expectedVersion: number }): Promise<AccessRole> {
    return this.#mutation(`/management/v1/access/roles/${encodeURIComponent(id)}`, 'PUT', input,
      (value): value is { contractVersion: 1; role: AccessRole } => isRecord(value) && value.contractVersion === 1 && isAccessRole(value.role) && value.role.id === id).then(result => result.role)
  }
  deleteAccessRole(id: string): Promise<unknown> {
    return this.#mutation(`/management/v1/access/roles/${encodeURIComponent(id)}`, 'DELETE', {},
      (value): value is { contractVersion: 1; deleted: true; id: string } => isRecord(value) && value.contractVersion === 1 && value.deleted === true && value.id === id)
  }
  replaceUserRoles(userId: string, roleIds: readonly string[]): Promise<unknown> {
    return this.#mutation(`/management/v1/access/users/${encodeURIComponent(userId)}/roles`, 'PUT', { roleIds },
      (value): value is { contractVersion: 1; userId: string } => isRecord(value) && value.contractVersion === 1 && value.userId === userId)
  }
  changeUsersDirectRoles(input: { userIds: readonly string[]; addRoleIds: readonly string[]; removeRoleIds: readonly string[] }): Promise<void> {
    return this.#mutation('/management/v1/access/users/roles/bulk', 'PUT', input,
      (value): value is { contractVersion: 1; updated: true } => isRecord(value) && value.contractVersion === 1 && value.updated === true).then(() => undefined)
  }
  changeUserMemberships(input: { add: readonly { userId: string; teamId: string }[]; remove: readonly { userId: string; teamId: string }[] }): Promise<void> {
    return this.#mutation('/management/v1/access/memberships/bulk', 'PUT', input,
      (value): value is { contractVersion: 1; updated: true } => isRecord(value) && value.contractVersion === 1 && value.updated === true).then(() => undefined)
  }
  setUserStatus(userId: string, expectedVersion: number, status: 'active' | 'inactive'): Promise<AccessUser> {
    return this.#mutation(`/management/v1/access/users/${encodeURIComponent(userId)}/status`, 'PUT', { expectedVersion, status },
      (value): value is { contractVersion: 1; user: AccessUser } => isRecord(value) && value.contractVersion === 1 && isAccessUser(value.user) && value.user.userId === userId).then(result => result.user)
  }
  updateAccessUser(userId: string, input: { expectedVersion: number; firstName: string; lastName: string; profile: Readonly<Record<string, unknown>> }): Promise<AccessUser> {
    return this.#mutation(`/management/v1/access/users/${encodeURIComponent(userId)}`, 'PUT', input,
      (value): value is { contractVersion: 1; user: AccessUser } => isRecord(value) && value.contractVersion === 1 && isAccessUser(value.user) && value.user.userId === userId).then(result => result.user)
  }
  listAccessInvitations(status: AccessInvitation['status'] = 'pending', signal?: AbortSignal, page = 1): Promise<AccessInvitationList> {
    const params = new URLSearchParams({ status, pagination: JSON.stringify({ page, limit: 50, total: true }) })
    return this.#request(`/management/v1/access/invitations?${params}`, signal, isAccessInvitationList)
  }
  createAccessInvitation(input: { email: string; roleIds?: readonly string[]; teamIds?: readonly string[]; expiresInDays: number }): Promise<AccessInvitation> {
    return this.#mutation('/management/v1/access/invitations', 'POST', input,
      (value): value is { contractVersion: 1; invitation: AccessInvitation } => isRecord(value) && value.contractVersion === 1 && isAccessInvitation(value.invitation)).then(result => result.invitation)
  }
  revokeAccessInvitation(id: string): Promise<void> {
    return this.#mutation(`/management/v1/access/invitations/${encodeURIComponent(id)}`, 'DELETE', {},
      (value): value is { contractVersion: 1; id: string; revoked: true } => isRecord(value) && value.contractVersion === 1 && value.id === id && value.revoked === true).then(() => undefined)
  }
  listAccessUserSessions(userId: string, signal?: AbortSignal): Promise<readonly AccessUserSession[]> {
    return this.#request(`/management/v1/access/users/${encodeURIComponent(userId)}/sessions`, signal,
      (value): value is { contractVersion: 1; sessions: readonly AccessUserSession[] } => isRecord(value) && value.contractVersion === 1 && Array.isArray(value.sessions) && value.sessions.every(isAccessUserSession)).then(result => result.sessions)
  }
  revokeAccessUserSession(userId: string, sessionId: string): Promise<boolean> {
    return this.#mutation(`/management/v1/access/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`, 'DELETE', {},
      (value): value is { contractVersion: 1; userId: string; sessionId: string; revoked: boolean } => isRecord(value) && value.contractVersion === 1 && value.userId === userId && value.sessionId === sessionId && typeof value.revoked === 'boolean').then(result => result.revoked)
  }

  listCredentials(): Promise<readonly ManagementCredential[]> {
    return this.#request('/management/v1/credentials', undefined, (value): value is ManagementCredentialListResponse => isRecord(value) && Array.isArray(value.credentials)).then(result => result.credentials)
  }
  createCredential(input: ManagementCredentialCreateInput): Promise<ManagementCredentialCreateResponse> {
    return this.#mutation('/management/v1/credentials', 'POST', input, (value): value is ManagementCredentialCreateResponse => isRecord(value) && isRecord(value.credential) && isString(value.secret))
  }
  revokeCredential(id: string): Promise<unknown> {
    return this.#mutation(`/management/v1/credentials/${encodeURIComponent(id)}/revoke`, 'POST', {}, (value): value is { revoked: true } => isRecord(value) && value.revoked === true)
  }
  updateCredential(id: string, input: ManagementCredentialUpdateInput): Promise<ManagementCredentialUpdateResponse> {
    return this.#mutation(`/management/v1/credentials/${encodeURIComponent(id)}`, 'PATCH', input, (value): value is ManagementCredentialUpdateResponse => isRecord(value) && isRecord(value.credential))
  }
  rotateCredential(id: string): Promise<ManagementCredentialRotateResponse> {
    return this.#mutation(`/management/v1/credentials/${encodeURIComponent(id)}/rotate`, 'POST', {}, (value): value is ManagementCredentialRotateResponse => isRecord(value) && isRecord(value.credential) && isString(value.secret))
  }

  listApplications(): Promise<ManagementApplicationListResponse> {
    return this.#request('/management/v1/applications', undefined, (value): value is ManagementApplicationListResponse => isRecord(value) && isRecord(value.remote) && Array.isArray(value.applications))
  }
  listJobs(input: { pagination?: Pagination; status?: JobStatus } = {}, signal?: AbortSignal): Promise<{ readonly contractVersion: 1 } & import('@aonida/sdk/contracts').Paginated<JobExecution, import('@aonida/sdk/contracts').PaginationInput>> {
    const query = integrityQuery(input)
    return this.#request(`/management/v1/jobs${query.size ? `?${query}` : ''}`, signal,
      (value): value is { readonly contractVersion: 1 } & import('@aonida/sdk/contracts').Paginated<JobExecution, import('@aonida/sdk/contracts').PaginationInput> => isRecord(value) && value.contractVersion === 1 &&
        Array.isArray(value.results) && value.results.every(isJobExecution) && isPaginationResult(value.pagination))
  }
  getJob(id: string, signal?: AbortSignal): Promise<JobExecution> {
    return this.#request(`/management/v1/jobs/${encodeURIComponent(id)}`, signal,
      (value): value is { job: JobExecution } => isRecord(value) && value.contractVersion === 1 && isJobResponse(value) && value.job.id === id).then(value => value.job)
  }
  cancelJob(id: string): Promise<{ changed: boolean; job: JobExecution }> {
    return this.#mutation(`/management/v1/jobs/${encodeURIComponent(id)}/cancel`, 'POST', {},
      (value): value is { changed: boolean; job: JobExecution } => isRecord(value) && value.contractVersion === 1 && typeof value.changed === 'boolean' && isJobExecution(value.job) && value.job.id === id)
  }
  retryJob(id: string): Promise<{ changed: boolean; job: JobExecution }> {
    return this.#mutation(`/management/v1/jobs/${encodeURIComponent(id)}/retry`, 'POST', {},
      (value): value is { changed: boolean; job: JobExecution } => isRecord(value) && value.contractVersion === 1 && typeof value.changed === 'boolean' && isJobExecution(value.job) && value.job.id === id)
  }
  listPublicationSchedules(input: { model?: string; documentId?: string; pagination?: Pagination } = {}, signal?: AbortSignal): Promise<import('@aonida/sdk/contracts').Paginated<DashboardPublicationSchedule, Pagination>> {
    const query = new URLSearchParams()
    if (input.model) query.set('model', input.model)
    if (input.pagination !== undefined) query.set('pagination', JSON.stringify(input.pagination))
    if (input.documentId) query.set('documentId', input.documentId)
    return this.#request(`/management/v1/publication-schedules${query.size ? `?${query}` : ''}`, signal,
      (value): value is import('@aonida/sdk/contracts').Paginated<DashboardPublicationSchedule, Pagination> => isRecord(value) && isPaginationResult(value.pagination) && Array.isArray(value.results) && value.results.every(isPublicationSchedule))
  }
  getPublicationSchedule(id: string, signal?: AbortSignal): Promise<DashboardPublicationSchedule> {
    return this.#request(`/management/v1/publication-schedules/${encodeURIComponent(id)}`, signal,
      (value): value is { schedule: DashboardPublicationSchedule } => isRecord(value) && isPublicationSchedule(value.schedule) && value.schedule.id === id).then(value => value.schedule)
  }
  createPublicationSchedule(model: string, documentId: string, input: Omit<DashboardPublicationScheduleInput, 'model' | 'documentId'>): Promise<DashboardPublicationSchedule> {
    return this.#mutation(`/management/v1/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(documentId)}/publication-schedules`, 'POST', input,
      (value): value is { schedule: DashboardPublicationSchedule } => isRecord(value) && isPublicationSchedule(value.schedule)).then(value => value.schedule)
  }
  updatePublicationSchedule(id: string, input: { expectedVersion: number; startsAt?: string; endsAt?: string | null }): Promise<DashboardPublicationSchedule> {
    return this.#mutation(`/management/v1/publication-schedules/${encodeURIComponent(id)}`, 'PUT', input,
      (value): value is { schedule: DashboardPublicationSchedule } => isRecord(value) && isPublicationSchedule(value.schedule) && value.schedule.id === id).then(value => value.schedule)
  }
  cancelPublicationSchedule(id: string, expectedVersion: number): Promise<DashboardPublicationSchedule> {
    return this.#mutation(`/management/v1/publication-schedules/${encodeURIComponent(id)}/cancel`, 'POST', { expectedVersion },
      (value): value is { schedule: DashboardPublicationSchedule } => isRecord(value) && isPublicationSchedule(value.schedule) && value.schedule.id === id).then(value => value.schedule)
  }
  retryPublicationSchedule(id: string, expectedVersion: number): Promise<DashboardPublicationSchedule> {
    return this.#mutation(`/management/v1/publication-schedules/${encodeURIComponent(id)}/retry`, 'POST', { expectedVersion },
      (value): value is { schedule: DashboardPublicationSchedule } => isRecord(value) && isPublicationSchedule(value.schedule) && value.schedule.id === id).then(value => value.schedule)
  }
  listContentReleases(input: { pagination?: Pagination; status?: string } = {}, signal?: AbortSignal): Promise<import('@aonida/sdk/contracts').Paginated<DashboardContentRelease, Pagination>> {
    const query = new URLSearchParams()
    if (input.pagination !== undefined) query.set('pagination', JSON.stringify(input.pagination))
    if (input.status) query.set('status', input.status)
    return this.#request(`/management/v1/content-releases${query.size ? `?${query}` : ''}`, signal,
      (value): value is import('@aonida/sdk/contracts').Paginated<DashboardContentRelease, Pagination> => isRecord(value) && isPaginationResult(value.pagination) && Array.isArray(value.results) && value.results.every(isContentRelease))
  }
  getContentRelease(id: string, signal?: AbortSignal): Promise<DashboardContentRelease> {
    return this.#request(`/management/v1/content-releases/${encodeURIComponent(id)}`, signal,
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  createContentRelease(input: { name: string; description?: string; entries: readonly DashboardContentReleaseEntry[] }): Promise<DashboardContentRelease> {
    return this.#mutation('/management/v1/content-releases', 'POST', input,
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release)).then(value => value.release)
  }
  updateContentRelease(id: string, input: { expectedVersion: number; name: string; description?: string; entries: readonly DashboardContentReleaseEntry[] }): Promise<DashboardContentRelease> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}`, 'PUT', input,
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  reviewContentRelease(id: string, expectedVersion: number): Promise<ReleaseReviewResponse> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}/review`, 'POST', { expectedVersion },
      (value): value is ReleaseReviewResponse => isRecord(value) && isContentRelease(value.release) && value.release.id === id &&
        isRecord(value.review) && typeof value.review.ready === 'boolean' &&
        Array.isArray(value.review.issues) && value.review.issues.every(isString) &&
        (value.review.findings === undefined || Array.isArray(value.review.findings) && value.review.findings.every(isReleaseFinding)))
      .then(({ release, review }) => ({ release, review: { ready: review.ready, issues: review.issues,
        ...(review.findings ? { findings: review.findings } : {}) } }))
  }
  publishContentRelease(id: string, expectedVersion: number): Promise<DashboardContentRelease> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}/publish`, 'POST', { expectedVersion },
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  retryContentRelease(id: string, expectedVersion: number): Promise<DashboardContentRelease> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}/retry`, 'POST', { expectedVersion },
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  scheduleContentRelease(id: string, expectedVersion: number, at: string, timeZone: string, reschedule = false): Promise<DashboardContentRelease> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}/schedule`, reschedule ? 'PUT' : 'POST', { expectedVersion, at, timeZone },
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  cancelContentRelease(id: string, expectedVersion: number): Promise<DashboardContentRelease> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}/cancel`, 'POST', { expectedVersion },
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  archiveContentRelease(id: string, expectedVersion: number): Promise<DashboardContentRelease> {
    return this.#mutation(`/management/v1/content-releases/${encodeURIComponent(id)}/archive`, 'POST', { expectedVersion },
      (value): value is { release: DashboardContentRelease } => isRecord(value) && isContentRelease(value.release) && value.release.id === id).then(value => value.release)
  }
  listSchedules(signal?: AbortSignal): Promise<readonly JobSchedule[]> {
    return this.#request('/management/v1/schedules', signal,
      (value): value is { schedules: readonly JobSchedule[] } => isRecord(value) && Array.isArray(value.schedules)).then(result => result.schedules)
  }
  createJobSchedule(input: JobScheduleInput): Promise<JobSchedule> {
    return this.#mutation('/management/v1/schedules', 'POST', input,
      (value): value is { schedule: JobSchedule } => isRecord(value) && isRecord(value.schedule)).then(result => result.schedule)
  }
  updateJobSchedule(id: string, input: { input?: unknown; everyMs?: number; cron?: string; timeZone?: string; overlap?: 'allow' | 'skip' }): Promise<boolean> {
    return this.#mutation(`/management/v1/schedules/${encodeURIComponent(id)}`, 'PUT', input,
      (value): value is { changed: boolean } => isRecord(value) && typeof value.changed === 'boolean').then(result => result.changed)
  }
  setJobScheduleActive(id: string, active: boolean): Promise<boolean> {
    return this.#mutation(`/management/v1/schedules/${encodeURIComponent(id)}/active`, 'POST', { active },
      (value): value is { changed: boolean } => isRecord(value) && typeof value.changed === 'boolean').then(result => result.changed)
  }
  cancelJobSchedule(id: string): Promise<boolean> {
    return this.#mutation(`/management/v1/schedules/${encodeURIComponent(id)}`, 'DELETE', {},
      (value): value is { changed: boolean } => isRecord(value) && typeof value.changed === 'boolean').then(result => result.changed)
  }
  getLayouts(scope: string, signal?: AbortSignal): Promise<{ layouts: LayoutPreferenceState }> {
    return this.#request(`/layouts/${encodeURIComponent(scope)}`, signal, (value): value is { layouts: LayoutPreferenceState } => isRecord(value) && isRecord(value.layouts))
  }
  savePersonalLayout(scope: string, preference: LayoutPreference): Promise<{ saved: StoredLayoutPreference }> {
    return this.#mutation(`/layouts/${encodeURIComponent(scope)}/personal`, 'PUT', { preference }, (value): value is { saved: StoredLayoutPreference } => isRecord(value) && isRecord(value.saved))
  }
  resetPersonalLayout(scope: string): Promise<unknown> {
    return this.#mutation(`/layouts/${encodeURIComponent(scope)}/personal`, 'DELETE', {}, (value): value is { removed: true } => isRecord(value) && value.removed === true)
  }
  /** `expectedRevision` is `null` while no project default exists. A stale revision is rejected with a concurrency conflict. */
  saveProjectLayout(scope: string, preference: LayoutPreference, expectedRevision: number | null): Promise<{ saved: StoredLayoutPreference }> {
    return this.#mutation(`/layouts/${encodeURIComponent(scope)}/project`, 'PUT', { preference, expectedRevision }, (value): value is { saved: StoredLayoutPreference } => isRecord(value) && isRecord(value.saved))
  }
  resetProjectLayout(scope: string, expectedRevision: number): Promise<unknown> {
    return this.#mutation(`/layouts/${encodeURIComponent(scope)}/project?expectedRevision=${expectedRevision}`, 'DELETE', {}, (value): value is { removed: true } => isRecord(value) && value.removed === true)
  }
  getTablePerspectives(scope: string, signal?: AbortSignal): Promise<StoredTablePerspectives> {
    return this.#request(`/perspectives/${encodeURIComponent(scope)}`, signal, (value): value is { perspectives: StoredTablePerspectives } =>
      isRecord(value) && isRecord(value.perspectives) && isRecord(value.perspectives.preference) && value.perspectives.preference.version === 1 &&
      Array.isArray(value.perspectives.preference.items) && (value.perspectives.revision === null || Number.isSafeInteger(value.perspectives.revision) && Number(value.perspectives.revision) > 0)).then(result => result.perspectives)
  }
  saveTablePerspectives(scope: string, perspectives: TablePerspectives, expectedRevision: number | null): Promise<StoredTablePerspectives> {
    return this.#mutation(`/perspectives/${encodeURIComponent(scope)}`, 'PUT', { perspectives, expectedRevision },
      (value): value is { saved: StoredTablePerspectives } => isRecord(value) && isRecord(value.saved) && isRecord(value.saved.preference) &&
      value.saved.preference.version === 1 && Array.isArray(value.saved.preference.items) && Number.isSafeInteger(value.saved.revision) && Number(value.saved.revision) > 0).then(result => result.saved)
  }
  /** Fresh installation: project, first locale and first administrator under the server setup policy. */
  setupInstallation(input: { readonly projectName: string; readonly locale: ContentLocaleInput; readonly administrator: AdministratorInput }, token: string): Promise<unknown> {
    return this.#mutation('/setup', 'POST', input, (value): value is { provisioned: true } => isRecord(value) && value.provisioned === true, token ? { authorization: `Bearer ${token}` } : {})
  }

  /** Existing initialized project without an administrator. */
  provisionAdministrator(administrator: AdministratorInput, token: string): Promise<unknown> {
    return this.#mutation('/setup/administrator', 'POST', { administrator }, (value): value is { provisioned: true } => isRecord(value) && value.provisioned === true, token ? { authorization: `Bearer ${token}` } : {})
  }

  getProjectLocalization(signal?: AbortSignal): Promise<ProjectLocalizationState> {
    return this.#request('/locales', signal, isProjectLocalizationState)
  }

  registerLocale(input: ContentLocaleInput): Promise<ContentLocale> {
    return this.#mutation('/locales', 'POST', input, (value): value is { locale: ContentLocale } => isRecord(value) && isContentLocale(value.locale))
      .then(result => result.locale)
  }

  updateLocale(input: ContentLocaleInput): Promise<ContentLocale> {
    const { code, ...metadata } = input
    return this.#mutation(`/locales/${encodeURIComponent(code)}`, 'PUT', metadata, (value): value is { locale: ContentLocale } => isRecord(value) && isContentLocale(value.locale))
      .then(result => result.locale)
  }

  setDefaultLocale(code: string): Promise<ProjectLocalizationState> {
    return this.#mutation('/default-locale', 'PUT', { code }, isProjectLocalizationState)
  }

  deleteRegisteredLocale(code: string): Promise<void> {
    return this.#mutation(`/locales/${encodeURIComponent(code)}`, 'DELETE', {}, (value): value is { deleted: true } => isRecord(value) && value.deleted === true).then(() => undefined)
  }

  getModelLocalePolicy(model: string, signal?: AbortSignal): Promise<ModelLocalePolicyResult> {
    return this.#request(`/models/${encodeURIComponent(model)}/locales`, signal, isModelLocalePolicyResult)
  }

  listModelLocalePolicies(signal?: AbortSignal): Promise<readonly ModelLocalePolicyEntry[]> {
    return this.#request('/model-locales', signal, (value): value is { policies: readonly ModelLocalePolicyEntry[] } =>
      isRecord(value) && Array.isArray(value.policies) && value.policies.every(isModelLocalePolicyEntry)).then(value => value.policies)
  }

  setModelLocalePolicy(model: string, policy: ModelLocalePolicy, expectedPolicy: ModelLocalePolicy): Promise<ModelLocalePolicyResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/locales`, 'PUT', { ...policy, expectedPolicy }, isModelLocalePolicyResult)
  }

  resetModelLocalePolicy(model: string, expectedPolicy: ModelLocalePolicy): Promise<ModelLocalePolicyResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/locales`, 'DELETE', { expectedPolicy }, isModelLocalePolicyResult)
  }

  inspectContentTransfer(model: string, file: File, locale?: string, signal?: AbortSignal): Promise<import('@aonida/modules/browser').ImportExportInspection> {
    const form = new FormData(); form.set('file', file, file.name)
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return this.#request(`/management/v1/models/${encodeURIComponent(model)}/content-transfer/inspect${query}`, signal,
      (value): value is { contractVersion: 1 } & import('@aonida/modules/browser').ImportExportInspection => isRecord(value) && value.contractVersion === 1 && isString(value.format) && isNumber(value.items) && Array.isArray(value.preview),
      { method: 'POST', body: form }).then(({ contractVersion: _version, ...result }) => result)
  }

  validateContentTransfer(model: string, file: File, config: Record<string, unknown>, locale?: string, signal?: AbortSignal, items?: readonly number[]): Promise<import('@aonida/modules/browser').ImportValidationResult> {
    const form = new FormData(); form.set('file', file, file.name); form.set('config', JSON.stringify(config))
    if (items) form.set('reviewItems', items.join(','))
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return this.#request(`/management/v1/models/${encodeURIComponent(model)}/content-transfer/validate${query}`, signal,
      (value): value is { contractVersion: 1 } & import('@aonida/modules/browser').ImportValidationResult => isRecord(value) && value.contractVersion === 1 && isNumber(value.total) && isNumber(value.valid) && isNumber(value.invalid) && Array.isArray(value.issues),
      { method: 'POST', body: form }).then(({ contractVersion: _version, ...result }) => result)
  }

  importContentTransfer(model: string, file: File, config: Record<string, unknown>, locale?: string, signal?: AbortSignal, reviewId?: string): Promise<import('@aonida/modules/browser').ImportResult> {
    const form = new FormData(); form.set('file', file, file.name); form.set('config', JSON.stringify(config))
    if (reviewId !== undefined) form.set('reviewId', reviewId)
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return this.#request(`/management/v1/models/${encodeURIComponent(model)}/content-transfer/import${query}`, signal,
      (value): value is { contractVersion: 1 } & import('@aonida/modules/browser').ImportResult => isRecord(value) && value.contractVersion === 1 && isNumber(value.total) && isNumber(value.created) && isNumber(value.updated) && isNumber(value.unknown) && Array.isArray(value.items),
      { method: 'POST', body: form }).then(({ contractVersion: _version, ...result }) => result)
  }

  async exportContentTransfer(model: string, input: Record<string, unknown>, locale?: string, signal?: AbortSignal): Promise<{ blob: Blob; filename: string; count: number }> {
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return this.#downloadTransfer(`/management/v1/models/${encodeURIComponent(model)}/content-transfer/export${query}`,
      { method: 'POST', headers: { accept: '*/*', 'content-type': 'application/json' }, body: JSON.stringify(input) },
      `${model}-content.${input.format === 'xlsx' ? 'xlsx' : input.format === 'csv' ? 'csv' : 'json'}`, signal)
  }

  queueContentImport(model: string, file: File, config: Record<string, unknown>, locale?: string, signal?: AbortSignal, reviewId?: string): Promise<JobExecution> {
    const form = new FormData()
    form.set('file', file, file.name)
    form.set('config', JSON.stringify(config))
    if (reviewId !== undefined) form.set('reviewId', reviewId)
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return this.#request(`/management/v1/models/${encodeURIComponent(model)}/content-transfer/import-job${query}`, signal,
      isJobResponse, { method: 'POST', body: form }).then(value => value.job)
  }

  queueContentExport(model: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<JobExecution> {
    return this.#request(`/management/v1/models/${encodeURIComponent(model)}/content-transfer/export-job`, signal, isJobResponse,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }).then(value => value.job)
  }

  contentTransferJob(id: string, signal?: AbortSignal): Promise<JobExecution> {
    return this.#request(`/management/v1/content-transfer/jobs/${encodeURIComponent(id)}`, signal, (value): value is { job: JobExecution } => isJobResponse(value) && value.job.id === id).then(value => value.job)
  }

  cancelContentTransferJob(id: string): Promise<JobExecution> {
    return this.#mutation(`/management/v1/content-transfer/jobs/${encodeURIComponent(id)}/cancel`, 'POST', {}, (value): value is { job: JobExecution } => isJobResponse(value) && value.job.id === id).then(value => value.job)
  }

  downloadContentTransferJob(id: string, signal?: AbortSignal) {
    return this.#downloadTransfer(`/management/v1/content-transfer/jobs/${encodeURIComponent(id)}/artifact`, { method: 'GET' }, 'content-export', signal)
  }

  async #downloadTransfer(path: string, request: RequestInit, defaultFilename: string, signal?: AbortSignal): Promise<{ blob: Blob; filename: string; count: number }> {
    signal?.throwIfAborted()
    let response: Response
    try { response = await this.fetcher(`${this.#baseUrl}${path}`, { ...request, ...(signal ? { signal } : {}) }) }
    catch (error) { if (signal?.aborted) throw error; throw new DashboardRequestError(0, 'NETWORK_ERROR', 'Dashboard API is unavailable. Check that the local server is running.') }
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined)
      signal?.throwIfAborted()
      const payload = isErrorBody(body) ? body.error : { code: 'HTTP_ERROR', message: `Dashboard API returned HTTP ${response.status}.` }
      throw new DashboardRequestError(response.status, payload.code, payload.message)
    }
    const disposition = response.headers.get('content-disposition') ?? ''
    const encodedFilename = /filename\*=UTF-8''([^;]{1,480})/i.exec(disposition)?.[1]
    let filename = /filename="([^"]{1,160})"/i.exec(disposition)?.[1] ?? defaultFilename
    try { if (encodedFilename) filename = decodeURIComponent(encodedFilename) } catch { /* Retain the plain filename. */ }
    const blob = await response.blob()
    signal?.throwIfAborted()
    return { blob, filename, count: Number(response.headers.get('x-aonida-exported-count') ?? 0) }
  }

  listDocuments(model: string, params: { tags?: import("aonida/contracts/dashboard").TagFilter; locale?: string | undefined; stage?: 'draft' | 'published'; pagination?: Pagination; publication?: 'draft' | 'published' | 'modified' | undefined; sort?: string | undefined; search?: string | undefined; allLocales?: boolean; view?: 'relationship' | 'selection'; translation?: import('@aonida/modules/browser').TranslationFilter; filters?: Readonly<Record<string, string>> | undefined; filterExpression?: FilterExpression | undefined }, signal?: AbortSignal): Promise<DashboardFindResult> {
    const query = new URLSearchParams()
    if (params.pagination !== undefined) query.set('pagination', typeof params.pagination === 'boolean' ? String(params.pagination) : JSON.stringify(params.pagination))
    if (params.locale) query.set('locale', params.locale)
    if (params.stage) query.set('stage', params.stage)
    if (params.publication) query.set('publication', params.publication)
    if (params.sort) query.set('sort', params.sort)
    if (params.search) query.set('q', params.search)
    if (params.view) query.set('view', params.view)
    if (params.allLocales) query.set('workspace', 'all')
    if (params.tags) query.set('tags', JSON.stringify(params.tags))
    if (params.translation) query.set('translation', params.translation)
    if (params.filterExpression?.length) query.set('filterExpression', JSON.stringify(params.filterExpression))
    for (const [field, value] of Object.entries(params.filters ?? {})) query.set(`filter.${field}`, value)
    return this.#request(`/models/${encodeURIComponent(model)}/documents?${query}`, signal, isFindResult)
  }

  hierarchy(model: string, params: { locale?: string | undefined; stage?: 'draft' | 'published' }, signal?: AbortSignal): Promise<HierarchySnapshot> {
    const query = new URLSearchParams()
    if (params.locale) query.set('locale', params.locale)
    if (params.stage) query.set('stage', params.stage)
    return this.#request(`/models/${encodeURIComponent(model)}/hierarchy?${query}`, signal, isHierarchySnapshot)
  }

  saveHierarchy(model: string, input: { locale?: string | undefined; expectedVersion: number; placements?: readonly { id: string; parentId: string | null; rank: number }[]; icon?: { id: string; value: string | null } }): Promise<HierarchySnapshot> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/hierarchy`, 'PUT', input, isHierarchySnapshot)
  }

  setHierarchyMode(model: string, input: { expectedVersion: number; mode: 'global' | 'per-locale'; referenceLocale?: string; locale?: string }): Promise<HierarchySnapshot> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/hierarchy/mode`, 'PUT', input, isHierarchySnapshot)
  }

  ordering(model: string, params: { source?: string; contextId?: string; locale?: string; search?: string; offset?: number; limit?: number }, signal?: AbortSignal): Promise<OrderingSnapshot> {
    const query = new URLSearchParams()
    if (params.source) query.set('source', params.source)
    if (params.contextId) query.set('contextId', params.contextId)
    if (params.locale) query.set('locale', params.locale)
    if (params.search) query.set('search', params.search)
    if (params.offset !== undefined) query.set('offset', String(params.offset))
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    return this.#request(`/models/${encodeURIComponent(model)}/ordering?${query}`, signal, isOrderingSnapshot)
  }

  orderingSources(model: string, signal?: AbortSignal): Promise<OrderingSourcesSnapshot> {
    return this.#request(`/models/${encodeURIComponent(model)}/ordering/sources`, signal, isOrderingSourcesSnapshot)
  }

  configureOrderingSources(model: string, input: { enabled: readonly string[]; globalEnabled: boolean; expectedVersion: number }): Promise<OrderingSourcesSnapshot> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/ordering/sources`, 'PUT', input, isOrderingSourcesSnapshot)
  }

  orderingContexts(model: string, params: { source: string; search?: string; offset?: number; limit?: number }, signal?: AbortSignal): Promise<{ contexts: readonly OrderingContext[]; total: number }> {
    const query = new URLSearchParams({ source: params.source })
    if (params.search) query.set('search', params.search)
    if (params.offset !== undefined) query.set('offset', String(params.offset))
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    return this.#request(`/models/${encodeURIComponent(model)}/ordering/contexts?${query}`, signal, isOrderingContexts)
  }

  saveOrdering(model: string, input: { source?: string; contextId?: string; locale?: string; expectedVersion: number; placements: readonly { id: string; beforeId?: string; afterId?: string }[] }): Promise<OrderingSnapshot> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/ordering`, 'PUT', input, isOrderingSnapshot)
  }

  setOrderingMode(model: string, input: { source?: string; contextId?: string; locale?: string; expectedVersion: number; mode: 'global' | 'per-locale'; referenceLocale?: string }): Promise<OrderingSnapshot> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/ordering/mode`, 'PUT', input, isOrderingSnapshot)
  }

  relatedHierarchyDocuments(model: string, id: string, params: { locale?: string | undefined; stage: 'draft' | 'published'; scope: 'direct' | 'subtree'; relation: string; pagination: Pagination }, signal?: AbortSignal): Promise<DashboardFindResult> {
    const query = new URLSearchParams({ stage: params.stage, scope: params.scope, relation: params.relation,
      pagination: typeof params.pagination === 'boolean' ? String(params.pagination) : JSON.stringify(params.pagination) })
    if (params.locale) query.set('locale', params.locale)
    return this.#request(`/models/${encodeURIComponent(model)}/hierarchy/${encodeURIComponent(id)}/related?${query}`, signal, isFindResult)
  }

  editorialFeed(mode: EditorialFeedMode, locale: string | undefined, allLocales: boolean, signal?: AbortSignal): Promise<{ entries: readonly EditorialFeedEntry[] }> {
    const query = new URLSearchParams({ mode })
    if (allLocales) query.set('workspace', 'all')
    else if (locale) query.set('locale', locale)
    return this.#request(`/editorial-feed?${query}`, signal, isEditorialFeed)
  }

  async searchDashboard(input: DashboardSearchInput, signal?: AbortSignal): Promise<DashboardSearchResponse> {
    const query = new URLSearchParams({ q: input.q, stage: input.stage })
    if (input.pagination !== undefined) query.set('pagination', JSON.stringify(input.pagination))
    if (input.locale) query.set('locale', input.locale)
    if (input.allLocales) query.set('workspace', 'all')
    const models = searchModels(input, 512)
    if (models === null) throw new DashboardRequestError(400, 'QUERY_VALIDATION_ERROR', 'Invalid search model selection.')
    if (models) query.set('model', models.join(','))
    if (input.scope) query.set('scope', input.scope)
    return this.#request(`/search?${query}`, signal, isDashboardSearchResponse)
  }

  resolveSearchReferences(input: { readonly ids: readonly { readonly model: string; readonly id: string; readonly locale?: string }[]; readonly locale?: string; readonly allLocales?: boolean; readonly stage: 'draft' | 'published' }, signal?: AbortSignal): Promise<DashboardSearchReferencesResponse> {
    const query = new URLSearchParams({ refs: JSON.stringify(input.ids), stage: input.stage })
    if (input.locale) query.set('locale', input.locale)
    if (input.allLocales) query.set('workspace', 'all')
    return this.#request(`/search/references?${query}`, signal, isDashboardSearchReferencesResponse)
  }

  async reorderCollection(model: string, first: string, second: string, firstVersion: number, secondVersion: number, locale?: string): Promise<void> {
    await this.#mutation(`/models/${encodeURIComponent(model)}/order`, 'POST', { first, second, firstVersion, secondVersion, ...(locale ? { locale } : {}) },
      (value): value is { ok: true } => isRecord(value) && value.ok === true)
  }

  changeCollection(model: string, ids: readonly string[], change: CollectionChange, reviewed?: { token: string; confirmShared: boolean }): Promise<CollectionChangePreview> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/collection-changes/${reviewed ? 'execute' : 'preview'}`, 'POST',
      { ids, change, ...reviewed }, (value): value is CollectionChangePreview => isRecord(value) && typeof value.token === 'string'
      && Array.isArray(value.records) && value.records.length === ids.length
      && value.records.every((row, index) => isRecord(row) && row.id === ids[index] && typeof row.title === 'string'
        && collectionOutcomes.some(status => status === row.status) && (!reviewed || row.status !== 'ready')))
  }

  glossaryMatches(model: string, id: string, sourceLocale: string, locale: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ sourceLocale, locale })
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/glossary?${params}`, signal,
      (value): value is { results: Array<Record<string, unknown> & { id: string }>; truncated: boolean } =>
        isRecord(value) && typeof value.truncated === 'boolean' && Array.isArray(value.results) &&
        value.results.every(item => isRecord(item) && typeof item.id === 'string'))
  }

  getDocument(model: string, id: string, locale?: string, signal?: AbortSignal, stage: 'draft' | 'published' = 'draft', allLocales = false): Promise<DashboardDocumentResult> {
    const params = new URLSearchParams()
    if (locale) params.set('locale', locale)
    if (stage !== 'draft') params.set('stage', stage)
    if (allLocales) params.set('workspace', 'all')
    const query = params.size ? `?${params}` : ''
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}${query}`, signal, documentFor(id, locale))
  }

  getSingleton(model: string, locale?: string, signal?: AbortSignal, stage: 'draft' | 'published' = 'draft', allLocales = false): Promise<DashboardDocumentResult> {
    const params = new URLSearchParams()
    if (locale) params.set('locale', locale)
    if (stage !== 'draft') params.set('stage', stage)
    if (allLocales) params.set('workspace', 'all')
    const query = params.size ? `?${params}` : ''
    return this.#request(`/models/${encodeURIComponent(model)}/singleton${query}`, signal, documentFor(undefined, locale))
  }

  getTranslations(model: string, id: string, signal?: AbortSignal, stage: 'draft' | 'published' = 'draft'): Promise<DashboardTranslationDetails> {
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/translations?stage=${stage}`, signal,
      (value): value is DashboardTranslationDetails => isTranslationDetails(value) && value.id === id && (!value.lifecycle || value.lifecycle.id === id))
  }

  createDocument(model: string, input: { duplicate?: true; locale?: string; data: Readonly<Record<string, unknown>>; parentId?: string | null }): Promise<DashboardDocumentResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents`, 'POST', input, documentFor(undefined, input.locale))
  }

  async uploadAsset(model: string, file: File, kind?: MediaKind, kinds?: readonly MediaKind[], options: { destination?: string; signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void; onTransfer?: (transfer: UploadTransfer) => void; transfer?: UploadTransfer; sourceFingerprint?: string } = {}): Promise<DashboardDocumentResult> {
    if (options.transfer && (!isUploadTransfer(options.transfer) || options.transfer.model !== model ||
      options.transfer.filename !== file.name || options.transfer.size !== file.size ||
      options.transfer.contentType !== (file.type || 'application/octet-stream') ||
      options.transfer.sourceFingerprint !== undefined && options.transfer.sourceFingerprint !== options.sourceFingerprint)) {
      throw new DashboardRequestError(400, 'UPLOAD_SOURCE_CHANGED', 'The selected file does not match the saved upload transfer.')
    }
    const params = new URLSearchParams({ filename: file.name })
    if (options.destination !== undefined) params.set('destination', options.destination)
    if (kind) params.set('kind', kind)
    if (kinds?.length) params.set('kinds', kinds.join(','))
    const path = `/models/${encodeURIComponent(model)}/assets?${params}`
    if (typeof XMLHttpRequest === 'undefined' && !this.#uploadTransportConfigured) {
      return this.#request(path, options.signal, isDocumentResult, { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file })
    }
    if (this.#uploadTransportConfigured) {
      const transfer = options.transfer ?? await this.#request('/media/upload-intents', options.signal, isUploadTransfer, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, destination: options.destination, filename: file.name, contentType: file.type || 'application/octet-stream', size: file.size }),
      })
      options.onTransfer?.(transfer)
      return this.#sendUpload(transfer.endpoint, file, options.signal, options.onProgress, transfer)
    }
    return this.#sendUpload(`${this.#baseUrl}${path}`, file, options.signal, options.onProgress)
  }

  #sendUpload(url: string, file: File, signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void, transfer?: UploadTransfer): Promise<DashboardDocumentResult> {
    if (transfer?.multipart) return this.#sendMultipartUpload(transfer, file, signal, onProgress).catch(error => {
      if (signal?.aborted) return this.#abortUpload(transfer)
      throw error
    })
    if (typeof XMLHttpRequest === 'undefined') return this.#sendUploadWithFetch(url, file, signal, onProgress, transfer)
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest()
      const finish = () => signal?.removeEventListener('abort', abort)
      const abort = () => request.abort()
      request.open('POST', url)
      request.withCredentials = transfer === undefined
      request.setRequestHeader('accept', 'application/json')
      request.setRequestHeader('content-type', file.type || 'application/octet-stream')
      if (transfer) request.setRequestHeader('authorization', `Bearer ${transfer.ticket}`)
      request.upload.onprogress = event => {
        if (event.lengthComputable) onProgress?.(event.loaded, event.total)
      }
      request.onerror = () => { finish(); reject(new DashboardRequestError(0, 'NETWORK_ERROR', 'Dashboard API is unavailable. Check that the local server is running.')) }
      request.onabort = () => {
        finish()
        void this.#abortUpload(transfer).catch(reject)
      }
      request.onload = () => {
        finish()
        let body: unknown
        try { body = JSON.parse(request.responseText) } catch { body = undefined }
        if (request.status === 401 && isErrorBody(body) && body.error.code === 'UNAUTHENTICATED') window.dispatchEvent(new Event('aonida-auth-required'))
        if (request.status < 200 || request.status >= 300) {
          const error = isErrorBody(body) ? body.error : { code: 'HTTP_ERROR', message: `Dashboard API returned HTTP ${request.status}.` }
          reject(new DashboardRequestError(request.status, error.code, error.message,
            'issues' in error && Array.isArray(error.issues) ? error.issues.filter(isFieldIssue) : [],
            'validation' in error && isFieldValidation(error.validation) ? error.validation : undefined,
            'params' in error && isOperationParameters(error.params) ? error.params : undefined,
            'presentation' in error && isOperationMessage(error.presentation) ? error.presentation : undefined,
            'errorReason' in error && isOperationErrorReason(error.errorReason) ? error.errorReason : undefined,
            'validationIssues' in error ? parseValidationIssues(error.validationIssues) : []))
          return
        }
        if (transfer) {
          if (!isUploadReceipt(body)) { reject(new DashboardRequestError(request.status, 'INVALID_RESPONSE', 'Upload transport returned an invalid receipt.')); return }
          void this.#finalizeUpload(transfer, body.receipt).then(resolve, reject)
          return
        }
        if (!isDocumentResult(body)) { reject(new DashboardRequestError(request.status, 'INVALID_RESPONSE', 'Dashboard API returned an invalid response.')); return }
        onProgress?.(file.size, file.size)
        resolve(body)
      }
      if (signal?.aborted) {
        finish()
        void this.#abortUpload(transfer).catch(reject)
        return
      }
      signal?.addEventListener('abort', abort, { once: true })
      request.send(file)
    })
  }

  async #sendMultipartUpload(transfer: UploadTransfer, file: File, signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void): Promise<DashboardDocumentResult> {
    const resumePath = '/media/upload-intents/' + encodeURIComponent(transfer.model) + '/' + encodeURIComponent(transfer.id) + '/resume'
    const plan = await this.#request(resumePath, signal, isMultipartResume, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: transfer.ticket }),
    })
    if (plan.finalizing) return this.#finalizeUpload(transfer, '')
    for (const partNumber of plan.completedParts) {
      if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > plan.partCount) throw new DashboardRequestError(0, 'INVALID_RESPONSE', 'Multipart upload returned invalid provider state.')
    }
    const completed = new Set(plan.completedParts)
    for (let partNumber = 1; partNumber <= plan.partCount; partNumber++) {
      if (completed.has(partNumber)) continue
      if (signal?.aborted) throw new DOMException('The upload was cancelled.', 'AbortError')
      const start = (partNumber - 1) * plan.partSize
      const end = Math.min(file.size, start + plan.partSize)
      const response = await this.fetcher(this.#baseUrl + resumePath.slice(0, -'/resume'.length) + '/parts/' + partNumber, {
        method: 'PUT', credentials: 'same-origin', headers: {
          accept: 'application/json', authorization: 'Bearer ' + transfer.ticket, 'content-type': 'application/octet-stream',
        }, body: file.slice(start, end), ...(signal ? { signal } : {}),
      })
      const body: unknown = await response.json().catch(() => undefined)
      if (!response.ok || !isRecord(body) || body.partNumber !== partNumber || body.size !== end - start)
        throw new DashboardRequestError(response.status, 'MULTIPART_PART_FAILED', 'The upload part could not be confirmed.')
      onProgress?.(end, file.size)
    }
    if (file.size !== transfer.size) throw new DashboardRequestError(400, 'UPLOAD_SIZE_CHANGED', 'The selected file size does not match the saved upload.')
    return this.#finalizeUpload(transfer, '')
  }

  async #sendUploadWithFetch(url: string, file: File, signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void, transfer?: UploadTransfer): Promise<DashboardDocumentResult> {
    let response: Response
    try {
      response = await this.fetcher(url, { method: 'POST', credentials: transfer ? 'omit' : 'same-origin', headers: {
        accept: 'application/json', 'content-type': file.type || 'application/octet-stream', ...(transfer ? { authorization: `Bearer ${transfer.ticket}` } : {}),
      }, body: file, ...(signal ? { signal } : {}) })
    } catch (error) {
      if (signal?.aborted) {
        if (transfer) return this.#abortUpload(transfer)
        throw error
      }
      throw new DashboardRequestError(0, 'NETWORK_ERROR', 'Dashboard API is unavailable. Check that the local server is running.')
    }
    const body: unknown = await response.json().catch(() => undefined)
    if (!response.ok) {
      const error = isErrorBody(body) ? body.error : { code: 'HTTP_ERROR', message: `Dashboard API returned HTTP ${response.status}.` }
      throw new DashboardRequestError(response.status, error.code, error.message)
    }
    if (transfer) {
      if (!isUploadReceipt(body)) throw new DashboardRequestError(response.status, 'INVALID_RESPONSE', 'Upload transport returned an invalid receipt.')
      const result = await this.#finalizeUpload(transfer, body.receipt)
      onProgress?.(file.size, file.size)
      return result
    }
    if (!isDocumentResult(body)) throw new DashboardRequestError(response.status, 'INVALID_RESPONSE', 'Dashboard API returned an invalid response.')
    onProgress?.(file.size, file.size)
    return body
  }

  async #abortUpload(transfer?: UploadTransfer): Promise<never> {
    if (transfer) {
      let cancelled: boolean
      try { cancelled = await this.#cancelUploadTransfer(transfer) }
      catch { throw new DashboardRequestError(0, 'UPLOAD_OUTCOME_UNKNOWN', 'Cancellation could not be confirmed. Retry to recover the same asset.') }
      if (!cancelled) throw new DashboardRequestError(0, 'UPLOAD_OUTCOME_UNKNOWN', 'The upload may have completed before cancellation. Retry to recover the same asset.')
    }
    throw new DOMException('The upload was cancelled.', 'AbortError')
  }

  async #cancelUploadTransfer(transfer: UploadTransfer): Promise<boolean> {
    const result = await this.#request(`/media/upload-intents/${encodeURIComponent(transfer.model)}/${encodeURIComponent(transfer.id)}/cancel`, undefined,
      (value): value is { ok: true; cancelled: boolean } => isRecord(value) && value.ok === true && typeof value.cancelled === 'boolean',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: transfer.ticket }) })
    return result.cancelled
  }

  async #finalizeUpload(transfer: UploadTransfer, receipt: string): Promise<DashboardDocumentResult> {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.#request(`/media/upload-intents/${encodeURIComponent(transfer.model)}/${encodeURIComponent(transfer.id)}/finalize`, undefined, isDocumentResult,
          { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(transfer.multipart ? { ticket: transfer.ticket } : { ticket: transfer.ticket, receipt }) })
      } catch (error) {
        lastError = error
        if (error instanceof DashboardRequestError && error.status > 0 && error.status < 500) throw error
      }
    }
    throw lastError
  }

  listAssets(model: string, params: { pagination?: Pagination; search: string; kind?: 'image' | 'video' | undefined }, signal?: AbortSignal): Promise<import('@aonida/sdk/contracts').Paginated<{ document: import('aonida/contracts/dashboard').DashboardDocument; metadata: DashboardMediaMetadata }, Pagination>> {
    const query = new URLSearchParams({ pagination: JSON.stringify(params.pagination ?? true), q: params.search })
    if (params.kind) query.set('kind', params.kind)
    return this.#request(`/models/${encodeURIComponent(model)}/assets?${query}`, signal, isAssetPage)
  }

  tags<const C extends import('aonida/contracts/dashboard').TagCommand>(command: C): Promise<import('aonida/contracts/dashboard').TagResponse<C>> {
    const validTag = (tag: unknown) => isRecord(tag) && typeof tag.id === 'string' && typeof tag.name === 'string' && typeof tag.color === 'string'
    return this.#mutation('/management/v1/tags', 'POST', command,
      (value): value is import('aonida/contracts/dashboard').TagResponse<C> => isRecord(value) && value.contractVersion === 1 &&
        (command.action === 'list' ? Array.isArray(value.results) && value.results.every(validTag) && isPaginationResult(value.pagination)
          : Array.isArray(value.tags) && value.tags.every(validTag) && isRecord(value.assignments) && typeof value.total === 'number' && typeof value.changed === 'number'))
  }

  async mediaCatalog(input: MediaCatalogQuery, signal?: AbortSignal): Promise<MediaCatalogPage> {
    const params = new URLSearchParams()
    const models = searchModels(input, 100)
    if (models === null) throw new DashboardRequestError(400, 'INVALID_OPERATION', 'Invalid media collections.')
    if (models) params.set('model', models.join(','))
    for (const [key, value] of Object.entries(input)) if (key !== 'model' && value !== undefined) params.set(key,
      key === 'filterExpression' || key === 'tags' || key === 'pagination' && typeof value !== 'boolean' ? JSON.stringify(value) : String(value))
    return this.#request(`/media?${params}`, signal, isMediaCatalog)
  }

  mediaUsage(asset: MediaIdentity, page: number, signal?: AbortSignal): Promise<MediaUsagePage> {
    return this.#request(`/media/${encodeURIComponent(asset.model)}/${encodeURIComponent(asset.id)}/usage?page=${page}`, signal, isMediaUsage)
  }

  mediaRetirement(asset: MediaIdentity, signal?: AbortSignal): Promise<MediaRetirementReview> {
    return this.#request(`/management/v1/media/${encodeURIComponent(asset.model)}/${encodeURIComponent(asset.id)}/retirement`, signal,
      isManagementMediaRetirementResponse).then(response => response.review)
  }

  confirmMediaRetirement(input: MediaRetirementConfirmationInput): Promise<MediaRetirementConfirmation> {
    const { model, id, scope, expectedVersion, expectedSourceVersion, impactToken, confirm } = input
    return this.#mutation(`/management/v1/media/${encodeURIComponent(model)}/${encodeURIComponent(id)}/retirement/confirm`, 'POST',
      { scope, expectedVersion, expectedSourceVersion, impactToken, confirm }, isManagementMediaRetirementConfirmationResponse)
      .then(response => response.result)
  }

  revalidateMediaRetirement(input: MediaRetirementRevalidationInput): Promise<MediaRetirementRevalidation> {
    const { model, id, ...review } = input
    return this.#mutation(`/management/v1/media/${encodeURIComponent(model)}/${encodeURIComponent(id)}/retirement/revalidate`, 'POST', review,
      isManagementMediaRetirementRevalidationResponse).then(response => response.result)
  }

  async deleteAssets(assets: readonly MediaIdentity[]): Promise<readonly MediaDeleteResult[]> {
    const result = await this.#mutation('/media/delete', 'POST', { assets }, isMediaDeletion)
    return result.results
  }

  assetDeliveryURL(model: string, id: string, renditionId?: string): string {
    const url = `${this.#baseUrl}/models/${encodeURIComponent(model)}/assets/${encodeURIComponent(id)}`
    return renditionId ? `${url}?rendition=${encodeURIComponent(renditionId)}` : url
  }

  listMediaRenditions(model: string, id: string, signal?: AbortSignal): Promise<readonly MediaRendition[]> {
    const path = `/management/v1/media/${encodeURIComponent(model)}/${encodeURIComponent(id)}/renditions`
    return this.#request(path, signal, (value): value is { contractVersion: 1; renditions: readonly MediaRendition[] } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.renditions) && value.renditions.every(isMediaRendition)).then(value => value.renditions)
  }

  async createMediaRendition(model: string, id: string, recipe: MediaRecipe, body: Blob, filename: string, signal?: AbortSignal): Promise<MediaRendition> {
    const params = new URLSearchParams({ recipe: JSON.stringify(recipe), filename })
    const path = `/management/v1/media/${encodeURIComponent(model)}/${encodeURIComponent(id)}/renditions?${params}`
    const response = await this.#request(path, signal, (value): value is { contractVersion: 1; rendition: MediaRendition } =>
      isRecord(value) && value.contractVersion === 1 && isMediaRendition(value.rendition),
    { method: 'POST', headers: { 'content-type': body.type || 'application/octet-stream' }, body })
    return response.rendition
  }

  async createServerMediaRendition(model: string, id: string, recipe: MediaRecipe, filename: string, signal?: AbortSignal): Promise<MediaRendition> {
    const params = new URLSearchParams({ recipe: JSON.stringify(recipe), filename, processing: 'server' })
    const path = `/management/v1/media/${encodeURIComponent(model)}/${encodeURIComponent(id)}/renditions?${params}`
    const response = await this.#request(path, signal, (value): value is { contractVersion: 1; rendition: MediaRendition } =>
      isRecord(value) && value.contractVersion === 1 && isMediaRendition(value.rendition), { method: 'POST' })
    return response.rendition
  }

  assetThumbnailURL(model: string, id: string): string {
    return `${this.assetDeliveryURL(model, id)}/thumbnail`
  }

  getAssetMetadata(model: string, id: string, signal?: AbortSignal): Promise<DashboardMediaMetadata> {
    return this.#request(`/models/${encodeURIComponent(model)}/assets/${encodeURIComponent(id)}/metadata`, signal, isMediaMetadata)
  }

  createSingleton(model: string, input: { locale?: string; data: Readonly<Record<string, unknown>> }): Promise<DashboardDocumentResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/singleton`, 'POST', input, documentFor(undefined, input.locale))
  }

  updateDocument(model: string, id: string, input: { locale?: string; data: Readonly<Record<string, unknown>>; expectedVersion?: number; expectedUpdatedAt?: string; mode?: 'autosave'; scope?: 'shared' | 'localized'; edit?: DocumentEditProof; selectionMappingKeys?: readonly string[]; selectionMappings?: readonly { readonly key: string; readonly threadId: string; readonly selection: { readonly start: { readonly blockId: string; readonly offset: number }; readonly end: { readonly blockId: string; readonly offset: number }; readonly quote: string; readonly before: string; readonly after: string } | null }[] }): Promise<DashboardDocumentResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}`, 'PATCH', input, documentFor(id, input.locale))
  }

  createLocale(model: string, id: string, input: { locale: string; data: Readonly<Record<string, unknown>>; expectedVersion?: number; explicitOnly?: boolean }): Promise<DashboardDocumentResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/locales`, 'POST', input, documentFor(id, input.locale))
  }

  async reviewTranslation(model: string, id: string, input: { locale: string; field: string; baseline: string; additional?: readonly { field: string; baseline: string }[]; expectedVersion: number }): Promise<void> {
    await this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/translation-review`, 'POST', input,
      (value): value is { reviewed: true } => isRecord(value) && value.reviewed === true)
  }

  /** Requests a suggestion. Nothing is saved; the caller decides what to apply. */
  translate(model: string, id: string, input: { mode: 'field' | 'document' | 'missing'; field?: string; fields?: readonly string[]; sourceLocale: string; targetLocale: string; overwrite?: boolean }, signal?: AbortSignal): Promise<TranslationSuggestion> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/translate`, 'POST', input,
      (value): value is TranslationSuggestion => isRecord(value) && value.model === model && value.id === id &&
        sameLocale(input.sourceLocale, value.sourceLocale) && sameLocale(input.targetLocale, value.targetLocale) &&
        Array.isArray(value.fields) && isRecord(value.values) && typeof value.targetExists === 'boolean', {}, signal)
  }

  lifecycleAction(model: string, id: string, action: 'publish' | 'unpublish' | 'discard', input: { locale?: string; expectedVersion?: number; includeShared?: boolean; impactToken?: string }): Promise<DashboardDocumentResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/${action}`, 'POST', input, documentFor(id, input.locale))
  }

  publishAll(model: string, id: string, expectedVersion: number, confirmShared: boolean, impactToken?: string): Promise<PublishAllResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/publish`, 'POST',
      { scope: 'all', expectedVersion, confirmShared, impactToken }, (value): value is PublishAllResult =>
        isRecord(value) && isNumber(value.version) && Number.isSafeInteger(value.version) && value.version > 0 &&
        Array.isArray(value.publishedLocales) && value.publishedLocales.every(isString) && typeof value.sharedChanged === 'boolean')
  }

  async deleteDocument(model: string, id: string, expectedVersion?: number, impactToken?: string): Promise<boolean> {
    const result = await this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}`, 'DELETE', { expectedVersion, impactToken }, isDeleted)
    return result.deleted
  }

  moveToTrash(model: string, id: string, expectedVersion?: number, impactToken?: string) {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}`, 'DELETE',
      { expectedVersion, impactToken, includeTrashReceipt: true },
      (value): value is { deleted: boolean; trashReceipt?: Pick<TrashEntry, 'model' | 'id' | 'trashedAt' | 'version'> } =>
        isRecord(value) && typeof value.deleted === 'boolean' &&
        (value.trashReceipt === undefined || isRecord(value.trashReceipt) && value.trashReceipt.model === model &&
          value.trashReceipt.id === id && isString(value.trashReceipt.trashedAt) &&
          Number.isFinite(Date.parse(value.trashReceipt.trashedAt)) &&
          (value.trashReceipt.version === undefined || isNumber(value.trashReceipt.version))))
  }

  async deleteLocale(model: string, id: string, locale: string, expectedVersion?: number): Promise<boolean> {
    const result = await this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/locales/${encodeURIComponent(locale)}`, 'DELETE', expectedVersion === undefined ? {} : { expectedVersion }, isDeleted)
    return result.deleted
  }

  getRevisions(model: string, id: string, locale?: string, pagination: Pagination = { mode: 'page', page: 1, limit: 20, total: true }, signal?: AbortSignal): Promise<DashboardRevisionResult> {
    const query = new URLSearchParams({ pagination: typeof pagination === 'boolean' ? String(pagination) : JSON.stringify(pagination) })
    if (locale) query.set('locale', locale)
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/revisions?${query}`, signal,
      (value): value is DashboardRevisionResult => isRevisionResult(value) && value.results.every(row =>
        row.model === model && row.documentId === id && (!locale || sameLocale(locale, row.locale))))
  }

  getRevision(model: string, id: string, revisionId: string, signal?: AbortSignal): Promise<DashboardRevision> {
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}`, signal,
      (value): value is DashboardRevision => isRevision(value) && value.model === model && value.documentId === id && value.id === revisionId)
  }

  getRevisionCheckpoint(model: string, id: string, revision: string, signal?: AbortSignal): Promise<CheckpointResponse> {
    return this.#request(this.#checkpointPath(model, id, revision), signal, isCheckpointResponse)
  }

  saveRevisionCheckpoint(model: string, id: string, revision: string, name: string | null): Promise<CheckpointResponse> {
    return this.#mutation(this.#checkpointPath(model, id, revision), 'PUT', { name }, isCheckpointResponse)
  }

  #checkpointPath(model: string, id: string, revision: string): string {
    return `/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revision)}/checkpoint`
  }

  releasePreview(model: string, id: string, release: string, version: number, locale?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ release, version: String(version) })
    if (locale) query.set('locale', locale)
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/release-preview?${query}`, signal,
      (value): value is { before: Record<string, unknown> | null; after: Record<string, unknown> | null } =>
        isRecord(value) && (value.before === null || isRecord(value.before)) && (value.after === null || isRecord(value.after)))
  }

  getRevisionComparison(model: string, id: string, left: string, right: string, locale?: string, signal?: AbortSignal): Promise<DashboardComparisonResult> {
    const query = new URLSearchParams({ left, right })
    if (locale) query.set('locale', locale)
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/comparison?${query}`, signal, isComparisonResult)
  }

  getActivity(model: string, id: string, params: { locale?: string; shared?: boolean; action?: string; field?: string; fieldIdentity?: readonly string[]; from?: string; to?: string; pagination?: Pagination }, signal?: AbortSignal): Promise<DashboardActivityResult> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, key === 'fieldIdentity' ? JSON.stringify(value) : key === 'pagination' && typeof value !== 'boolean' ? JSON.stringify(value) : String(value))
    return this.#request(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/activity${query.size ? `?${query}` : ''}`, signal, isActivityResult)
  }

  restoreRevision(model: string, id: string, revisionId: string, input: { locale?: string; expectedVersion: number; includeShared?: boolean }): Promise<DashboardDocumentResult> {
    return this.#mutation(`/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}/restore`, 'POST', input, documentFor(id, input.locale))
  }

  listRedirects(input: { page: number; limit: number; scopeKey?: string; query?: string; statusCode?: 301 | 302; origin?: 'manual' | 'automatic'; enabled?: boolean; sort?: string }, signal?: AbortSignal) {
    const params = new URLSearchParams({ pagination: JSON.stringify({ page: input.page, limit: input.limit, total: true }) })
    for (const key of ['scopeKey', 'query', 'statusCode', 'origin', 'enabled', 'sort'] as const) {
      const value = input[key]
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    return this.#request(`/management/v1/redirects?${params}`, signal, (value): value is { contractVersion: 1; results: DashboardRedirectRule[]; pagination: import('@aonida/sdk/contracts').PaginationResult<{ total: true }> } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.results) && value.results.every(isDashboardRedirectRule) &&
      isPaginationResult(value.pagination) && isRecord(value.pagination) && value.pagination.mode === 'page' && !!value.pagination.total)
  }

  createRedirect(input: DashboardRedirectInput): Promise<{ contractVersion: 1; redirect: DashboardRedirectRule }> {
    return this.#mutation('/management/v1/redirects', 'POST', input, isRedirectResponse)
  }

  updateRedirect(id: string, input: Omit<DashboardRedirectInput, 'scopeKey'> & { expectedUpdatedAt: string }): Promise<{ contractVersion: 1; redirect: DashboardRedirectRule }> {
    return this.#mutation(`/management/v1/redirects/${encodeURIComponent(id)}`, 'PUT', input, isRedirectResponse)
  }

  deleteRedirect(id: string): Promise<{ contractVersion: 1; deleted: true; id: string }> {
    return this.#mutation(`/management/v1/redirects/${encodeURIComponent(id)}`, 'DELETE', {}, (value): value is { contractVersion: 1; deleted: true; id: string } =>
      isRecord(value) && value.contractVersion === 1 && value.deleted === true && value.id === id)
  }

  listRedirectScopes(signal?: AbortSignal): Promise<{ contractVersion: 1; scopes: DashboardRedirectScope[] }> {
    return this.#request('/management/v1/redirects/scopes', signal, (value): value is { contractVersion: 1; scopes: DashboardRedirectScope[] } =>
      isRecord(value) && value.contractVersion === 1 && Array.isArray(value.scopes) && value.scopes.every(isDashboardRedirectScope))
  }

  createRedirectScope(input: { key: string; name: string; description?: string }): Promise<{ contractVersion: 1; scope: DashboardRedirectScope }> {
    return this.#mutation('/management/v1/redirects/scopes', 'POST', input, isRedirectScopeResponse)
  }

  updateRedirectScope(id: string, input: { name: string; description?: string; expectedUpdatedAt: string }): Promise<{ contractVersion: 1; scope: DashboardRedirectScope }> {
    return this.#mutation(`/management/v1/redirects/scopes/${encodeURIComponent(id)}`, 'PUT', input, isRedirectScopeResponse)
  }

  deleteRedirectScope(id: string): Promise<{ contractVersion: 1; deleted: true; id: string }> {
    return this.#mutation(`/management/v1/redirects/scopes/${encodeURIComponent(id)}`, 'DELETE', {}, (value): value is { contractVersion: 1; deleted: true; id: string } =>
      isRecord(value) && value.contractVersion === 1 && value.deleted === true && value.id === id)
  }

  #mutation<T>(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body: unknown, isResponse: (value: unknown) => value is T, headers: Record<string, string> = {}, signal?: AbortSignal, keepalive = false): Promise<T> {
    return this.#request(path, signal, isResponse, { method, ...(keepalive && { keepalive }), headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  }

  async #request<T>(path: string, signal: AbortSignal | undefined, isResponse: (value: unknown) => value is T, init: RequestInit = {}): Promise<T> {
    const write = init.method !== undefined && init.method !== 'GET' && init.method !== 'HEAD'
    // Let synchronous observer cleanup (including StrictMode replay) cancel reads before dispatch.
    if (!write && signal) await Promise.resolve()
    signal?.throwIfAborted()
    let response: Response
    try {
      response = await this.fetcher(`${this.#baseUrl}${path}`, { ...init, ...(signal ? { signal } : {}), headers: { accept: 'application/json', ...init.headers } })
    } catch (error) {
      if (write) throw new DashboardRequestError(0, 'OUTCOME_UNKNOWN', 'Check the current state before retrying.', [], undefined, undefined, undefined, undefined, [], 'unknown')
      if (signal?.aborted) throw error
      throw new DashboardRequestError(0, 'NETWORK_ERROR', 'Dashboard API is unavailable. Check that the local server is running.')
    }
    const body: unknown = await response.json().catch(() => undefined)
    if (!write) signal?.throwIfAborted()
    // A session that ended while the Dashboard is open: let the gate show sign-in again.
    if (response.status === 401 && isErrorBody(body) && body.error.code === 'UNAUTHENTICATED' && typeof window !== 'undefined') window.dispatchEvent(new Event('aonida-auth-required'))
    if (!response.ok) {
      const payload = isErrorBody(body) ? body.error : { code: 'HTTP_ERROR', message: `Dashboard API returned HTTP ${response.status}.` }
      throw new DashboardRequestError(response.status, payload.code, payload.message, 'issues' in payload && Array.isArray(payload.issues) ? payload.issues.filter(isFieldIssue) : [],
        'validation' in payload && isFieldValidation(payload.validation) ? payload.validation : undefined,
        'params' in payload && isOperationParameters(payload.params) ? payload.params : undefined,
        'presentation' in payload && isOperationMessage(payload.presentation) ? payload.presentation : undefined,
        'errorReason' in payload && isOperationErrorReason(payload.errorReason) ? payload.errorReason : undefined,
        'validationIssues' in payload ? parseValidationIssues(payload.validationIssues) : [],
        'outcome' in payload && (payload.outcome === 'committed' || payload.outcome === 'rolled_back' || payload.outcome === 'unknown' || payload.outcome === 'not_started')
          ? payload.outcome : write && (response.status >= 500 || response.status === 408) ? 'unknown' : undefined,
        response.headers.get('x-request-id') ?? undefined)
    }
    if (!isResponse(body)) throw new DashboardRequestError(response.status, 'INVALID_RESPONSE', 'Dashboard API returned an invalid response.',
      [], undefined, undefined, undefined, undefined, [], write ? 'unknown' : undefined, response.headers.get('x-request-id') ?? undefined)
    return body
  }
}

interface AccessRole { id: string; name: string; description: string; permissions: readonly string[]; version: number; createdAt: string; updatedAt: string }
interface AccessTeam { id: string; name: string; description: string; memberCount: number; version: number; createdAt: string; updatedAt: string }
interface AccessTeamMember { userId: string; name: string; email: string; status: 'active' | 'inactive' }
type AccessTeamList = { contractVersion: 1; } & import('@aonida/sdk/contracts').Paginated<AccessTeam, { total: true }>
type AccessTeamMemberList = { contractVersion: 1; } & import('@aonida/sdk/contracts').Paginated<AccessTeamMember, { total: true }>
interface AccessUserRoleAssignment { role: AccessRole; direct: boolean; teams: readonly { id: string; name: string }[] }
interface AccessUser { userId: string; email: string; name: string; firstName: string; lastName: string; profile: Record<string, unknown>; status: 'active' | 'inactive'; superAdmin: boolean; roles: readonly AccessRole[]; teamMemberships: readonly {id:string;name:string}[]; effectiveRoleAssignments: readonly AccessUserRoleAssignment[]; permissions: readonly string[]; version: number; createdAt: string; updatedAt: string }
interface AccountProfile { userId: string; email: string; name: string; firstName: string; lastName: string; profile: Record<string, unknown>; version: number }
type AccessUserList = { contractVersion: 1; profileFields: readonly DashboardField[]; } & import('@aonida/sdk/contracts').Paginated<AccessUser, { total: true }>
interface AccessInvitation { id: string; email: string; roleIds: readonly string[]; teamIds: readonly string[]; status: 'pending' | 'accepted' | 'expired' | 'revoked'; expiresAt: string; createdAt: string; createdBy: string | null; acceptedAt: string | null }
type AccessInvitationList = { contractVersion: 1; } & import('@aonida/sdk/contracts').Paginated<AccessInvitation, { total: true }>
interface AccessUserSession { id: string; createdAt: string; expiresAt: string; ipAddress: string | null; userAgent: string | null }
function isAccessUserSession(value: unknown): value is AccessUserSession {
  return isRecord(value) && isString(value.id) && isString(value.createdAt) && isString(value.expiresAt) && (value.ipAddress === null || isString(value.ipAddress)) && (value.userAgent === null || isString(value.userAgent))
}
function isAccessInvitation(value: unknown): value is AccessInvitation {
  return isRecord(value) && isString(value.id) && isString(value.email) && Array.isArray(value.roleIds) && value.roleIds.every(isString) && Array.isArray(value.teamIds) && value.teamIds.every(isString) &&
    ['pending', 'accepted', 'expired', 'revoked'].includes(String(value.status)) && isString(value.expiresAt) && isString(value.createdAt) && (value.createdBy === null || isString(value.createdBy)) && (value.acceptedAt === null || isString(value.acceptedAt))
}
function isAccessInvitationList(value: unknown): value is AccessInvitationList {
  return isRecord(value) && value.contractVersion === 1 && Array.isArray(value.results) && value.results.every(isAccessInvitation) && isPaginationResult(value.pagination) && isRecord(value.pagination) && value.pagination.mode === 'page' && !!value.pagination.total
}
interface AccessPermission { id: string; resource: string; action: string; label: string | Record<string, string>; group: string; protected?: boolean }
function isAccessPermission(value: unknown): value is AccessPermission {
  return isRecord(value) && isString(value.id) && isString(value.resource) && isString(value.action) &&
    (isString(value.label) || isRecord(value.label) && Object.values(value.label).every(isString)) && isString(value.group) && (value.protected === undefined || typeof value.protected === 'boolean')
}
function isAccessRole(value: unknown): value is AccessRole {
  return isRecord(value) && isString(value.id) && isString(value.name) && isString(value.description) && Array.isArray(value.permissions) && value.permissions.every(isString) && isNumber(value.version) && isString(value.createdAt) && isString(value.updatedAt)
}
function isAccessTeam(value: unknown): value is AccessTeam {
  return isRecord(value) && isString(value.id) && isString(value.name) && isString(value.description) && isNumber(value.memberCount) &&
    isNumber(value.version) && isString(value.createdAt) && isString(value.updatedAt)
}
function isAccessTeamMember(value: unknown): value is AccessTeamMember {
  return isRecord(value) && isString(value.userId) && isString(value.name) && isString(value.email) && (value.status === 'active' || value.status === 'inactive')
}
function isAccessTeamList(value: unknown): value is AccessTeamList {
  return isRecord(value) && value.contractVersion === 1 && Array.isArray(value.results) && value.results.every(isAccessTeam) && isPaginationResult(value.pagination) && isRecord(value.pagination) && value.pagination.mode === 'page' && !!value.pagination.total
}
function isAccessTeamMemberList(value: unknown): value is AccessTeamMemberList {
  return isRecord(value) && value.contractVersion === 1 && Array.isArray(value.results) && value.results.every(isAccessTeamMember) && isPaginationResult(value.pagination) && isRecord(value.pagination) && value.pagination.mode === 'page' && !!value.pagination.total
}
function isAccessUser(value: unknown): value is AccessUser {
  return isRecord(value) && isString(value.userId) && isString(value.email) && isString(value.name) && isString(value.firstName) && isString(value.lastName) &&
    isRecord(value.profile) && (value.status === 'active' || value.status === 'inactive') && typeof value.superAdmin === 'boolean' && Array.isArray(value.roles) && value.roles.every(isAccessRole) &&
    Array.isArray(value.teamMemberships) && value.teamMemberships.every((team: unknown) => isRecord(team) && isString(team.id) && isString(team.name)) &&
    Array.isArray(value.effectiveRoleAssignments) && value.effectiveRoleAssignments.every((assignment: unknown) => isRecord(assignment) && isAccessRole(assignment.role) && typeof assignment.direct === 'boolean' && Array.isArray(assignment.teams) && assignment.teams.every((team: unknown) => isRecord(team) && isString(team.id) && isString(team.name))) &&
    Array.isArray(value.permissions) && value.permissions.every(isString) && isNumber(value.version) && isString(value.createdAt) && isString(value.updatedAt)
}
function isAccountProfile(value: unknown): value is AccountProfile {
  return isRecord(value) && isString(value.userId) && isString(value.email) && isString(value.name) &&
    isString(value.firstName) && isString(value.lastName) && isRecord(value.profile) && Number.isSafeInteger(value.version) && Number(value.version) > 0
}
function isAccessUserList(value: unknown): value is AccessUserList {
  return isRecord(value) && value.contractVersion === 1 && Array.isArray(value.results) && value.results.every(isAccessUser) &&
    Array.isArray(value.profileFields) && value.profileFields.every(isDashboardField) && isPaginationResult(value.pagination) && isRecord(value.pagination) && value.pagination.mode === 'page' && !!value.pagination.total
}
function isIdentityDirectory(value: unknown): value is { contractVersion: 1; users: readonly DashboardIdentityOption[] } {
  return isRecord(value) && value.contractVersion === 1 && Array.isArray(value.users) &&
    value.users.every(user => isRecord(user) && isString(user.id) && isString(user.name))
}

function isErrorBody(value: unknown): value is DashboardErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false
  const error = value.error
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error && typeof error.code === 'string' && typeof error.message === 'string'
}

function isFieldValidation(value: unknown): value is import('@aonida/modules/browser').FieldValidation {
  if (!isRecord(value) || typeof value.path !== 'string' || typeof value.reason !== 'string') return false
  const knownReason = (fieldValidationReasons as readonly string[]).includes(value.reason) ||
    ['minLength', 'maxLength', 'minValue', 'maxValue', 'minRows', 'maxRows'].includes(value.reason) &&
    typeof value.limit === 'number' && Number.isFinite(value.limit)
  return knownReason && (value.literalMessage === undefined || isString(value.literalMessage) && value.literalMessage.trim().length > 0 && value.literalMessage.length <= 2000) && (value.presentation === undefined || isOperationMessage(value.presentation))
}

function parseValidationIssues(value: unknown): readonly import('@aonida/modules/browser').ValidationIssue[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 50).filter((issue): issue is import('@aonida/modules/browser').ValidationIssue => isRecord(issue) &&
    isString(issue.path) && issue.path.length <= 500 && isString(issue.code) && issue.code.length <= 80 &&
    isString(issue.message) && issue.message.length <= 2000)
}

function isOperationParameters(value: unknown): value is import('@aonida/modules/browser').OperationParameters {
  if (!isRecord(value) || Object.keys(value).length > 32) return false
  return Object.entries(value).every(([key, item]) => /^[\w-]{1,64}$/.test(key) &&
    !['__proto__', 'prototype', 'constructor'].includes(key) &&
    (typeof item === 'string' && item.length <= 2000 || typeof item === 'number' && Number.isFinite(item) || typeof item === 'boolean'))
}

function isOperationMessage(value: unknown): value is import('@aonida/modules/browser').OperationMessage {
  if (!isRecord(value) || typeof value.key !== 'string') return false
  const parts = value.key.split('.')
  return parts.length >= 3 && parts[0] === 'modules' && parts.slice(1).every(part =>
    /^[\w-]{1,64}$/.test(part) && !['__proto__', 'prototype', 'constructor'].includes(part)) &&
    (value.params === undefined || isOperationParameters(value.params))
}

function isOperationErrorReason(value: unknown): value is import('@aonida/modules/browser').OperationErrorReason {
  return typeof value === 'string' && (operationErrorReasons as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

function isDashboardRedirectRule(value: unknown): value is DashboardRedirectRule {
  return isRecord(value) && typeof value.id === 'string' && typeof value.scopeId === 'string' && typeof value.scopeKey === 'string' && typeof value.scopeName === 'string' && typeof value.sourcePath === 'string' && typeof value.destinationPath === 'string' &&
    (value.statusCode === 301 || value.statusCode === 302) && typeof value.enabled === 'boolean' &&
    (value.origin === 'manual' || value.origin === 'automatic') && typeof value.createdAt === 'string' && typeof value.updatedAt === 'string' &&
    (value.notes === undefined || typeof value.notes === 'string')
}
function isDashboardRedirectScope(value: unknown): value is DashboardRedirectScope {
  return isRecord(value) && typeof value.id === 'string' && typeof value.key === 'string' && typeof value.name === 'string' &&
    (value.description === undefined || typeof value.description === 'string') && typeof value.createdAt === 'string' && typeof value.updatedAt === 'string'
}
function isRedirectResponse(value: unknown): value is { contractVersion: 1; redirect: DashboardRedirectRule } {
  return isRecord(value) && value.contractVersion === 1 && isDashboardRedirectRule(value.redirect)
}
function isRedirectScopeResponse(value: unknown): value is { contractVersion: 1; scope: DashboardRedirectScope } {
  return isRecord(value) && value.contractVersion === 1 && isDashboardRedirectScope(value.scope)
}

function isDashboardSearchResult(value: unknown): value is DashboardSearchResult {
  return isRecord(value) && isString(value.model) && isString(value.id) && isString(value.title) && isString(value.collection) &&
    (value.kind === 'document' || value.kind === 'singleton' || value.kind === 'media') &&
    value.singleton === (value.kind === 'singleton') && (value.stage === 'draft' || value.stage === 'published') &&
    (value.locale === undefined || isString(value.locale))
}

function isDashboardSearchResponse(value: unknown): value is DashboardSearchResponse {
  return isRecord(value) && (value.tags === undefined || Array.isArray(value.tags) && value.tags.length <= 5 &&
    value.tags.every(tag => isRecord(tag) && isString(tag.id) && isString(tag.name))) &&
    Array.isArray(value.results) && value.results.every(isDashboardSearchResult) && isPaginationResult(value.pagination)
}

function isDashboardSearchReferencesResponse(value: unknown): value is DashboardSearchReferencesResponse {
  return isRecord(value) && Array.isArray(value.references) && value.references.every(reference => isRecord(reference) && isString(reference.model) &&
    isString(reference.id) && typeof reference.available === 'boolean' && (reference.title === undefined || isString(reference.title)) &&
    (reference.collection === undefined || isString(reference.collection)) && (reference.singleton === undefined || typeof reference.singleton === 'boolean') &&
    (reference.stage === 'draft' || reference.stage === 'published') && (reference.locale === undefined || isString(reference.locale)))
}
function isDeleted(value: unknown): value is { deleted: boolean } { return isRecord(value) && typeof value.deleted === 'boolean' }
function isString(value: unknown): value is string { return typeof value === 'string' }
function isNumber(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) }
function isDiagnosticCheck(value: unknown): value is DiagnosticCheck {
  return isRecord(value) && isString(value.code) && isString(value.capability) && isString(value.message) &&
    (value.severity === 'info' || value.severity === 'warning' || value.severity === 'error') &&
    (value.status === 'healthy' || value.status === 'disabled' || value.status === 'misconfigured' || value.status === 'unavailable' || value.status === 'degraded' || value.status === 'unknown') &&
    (value.remediation === undefined || isString(value.remediation)) &&
    (value.correlationId === undefined || isString(value.correlationId)) &&
    (value.location === undefined || isRecord(value.location) && isString(value.location.file) && isNumber(value.location.line) && isNumber(value.location.column)) &&
    (value.evidence === undefined || value.evidence === 'declared' || value.evidence === 'probed' || value.evidence === 'not-probed') &&
    (value.phase === undefined || typeof value.phase === 'string' && ['configuration', 'startup', 'dashboard', 'ready'].includes(value.phase)) &&
    (value.owner === undefined || typeof value.owner === 'string' && /^(?:content-transfer|[a-z][A-Za-z0-9]{0,63})$/.test(value.owner)) &&
    (value.declarationPath === undefined || typeof value.declarationPath === 'string' && /^modules\.(required|optional)$/.test(value.declarationPath)) &&
    (value.dependencyChain === undefined || Array.isArray(value.dependencyChain) && value.dependencyChain.length <= 16 && value.dependencyChain.every(item => typeof item === 'string' && /^(?:content-transfer|[a-z][A-Za-z0-9]{0,63})$/.test(item)))
}
function isDevelopmentDiagnosticStatus(value: unknown): value is DevelopmentDiagnosticStatus {
  return isRecord(value) && typeof value.status === 'string' && ['failed', 'starting', 'resolved', 'current', 'stale', 'unavailable'].includes(value.status) &&
    (value.phase === undefined || typeof value.phase === 'string' && ['configuration', 'startup', 'dashboard', 'ready'].includes(value.phase)) &&
    (value.diagnostic === undefined || isDiagnosticCheck(value.diagnostic))
}
function optionalNumber(value: Record<string, unknown>, keys: readonly string[]): boolean { return keys.every(key => value[key] === undefined || isNumber(value[key])) }
function optionalString(value: Record<string, unknown>, keys: readonly string[]): boolean { return keys.every(key => value[key] === undefined || isString(value[key])) }
function isTranslation(value: unknown): value is { readonly locale: string; readonly localeId: string } { return isRecord(value) && isString(value.locale) && isString(value.localeId) }
function isDocument(value: unknown): boolean { return isRecord(value) && isString(value.id) && isString(value.createdAt) && isString(value.updatedAt) &&
  (value.recordCapabilities === undefined || isRecordCapabilities(value.recordCapabilities)) }
function isRecordCapabilities(value: unknown): boolean { return isRecord(value) && ['update', 'delete', 'restore', 'publish', 'unpublish'].every(key => typeof value[key] === 'boolean') }
function isMediaMetadata(value: unknown): value is DashboardMediaMetadata { return isRecord(value) && isString(value.contentType) && isString(value.filename) && isNumber(value.size) && isString(value.createdAt) && ['image', 'video', 'audio', 'file'].includes(String(value.kind)) && optionalNumber(value, ['width', 'height', 'duration', 'orientation', 'rotation', 'trackCount']) && optionalString(value, ['format', 'videoCodec', 'audioCodec']) }
function isMediaRendition(value: unknown): value is MediaRendition {
  return isRecord(value) && isString(value.model) && isString(value.id) && isString(value.renditionId) &&
    ['image', 'video', 'audio'].includes(String(value.kind)) && isRecord(value.recipe) && isRecord(value.file) &&
    isString(value.file.filename) && isString(value.file.contentType) && isNumber(value.file.size) &&
    optionalNumber(value.file, ['width', 'height', 'duration', 'orientation', 'rotation', 'trackCount']) &&
    optionalString(value.file, ['format', 'videoCodec', 'audioCodec']) && isString(value.createdAt)
}
function sameLocale(requested: string, received: unknown): boolean {
  if (typeof received !== 'string') return false
  if (requested === received) return true
  try { return Intl.getCanonicalLocales(requested)[0] === Intl.getCanonicalLocales(received)[0] } catch { return false }
}
function documentFor(id: string | undefined, locale?: string) {
  return (value: unknown): value is DashboardDocumentResult => {
    if (!isDocumentResult(value)) return false
    const expected = id ?? value.document?.id ?? value.workspace?.id
    return (!value.document || value.document.id === expected &&
      (!locale || locale === 'all' || value.document.locale === undefined || sameLocale(locale, value.document.locale))) &&
      (!value.workspace || value.workspace.id === expected) && (!value.lifecycle || value.lifecycle.id === expected)
  }
}
function isDocumentResult(value: unknown): value is DashboardDocumentResult { return isRecord(value) && (value.document === null || isDocument(value.document)) && Array.isArray(value.translations) && value.translations.every(isTranslation) && (value.workspace === undefined || isWorkspace(value.workspace)) }
function isPaginationResult(value: unknown): boolean {
  if (value === false) return true
  if (!isRecord(value) || !isRecord(value.nav) || !isRecord(value.nav.has) || typeof value.nav.has.prev !== 'boolean' || typeof value.nav.has.next !== 'boolean') return false
  const totalValid = value.total === undefined || isRecord(value.total) && isNumber(value.total.items) &&
    (value.mode === 'cursor' || isNumber(value.total.pages))
  if (!totalValid || !isNumber(value.limit)) return false
  if (value.mode === 'cursor') return isRecord(value.nav.cursors) &&
    (value.nav.cursors.prev === null || isString(value.nav.cursors.prev)) && (value.nav.cursors.next === null || isString(value.nav.cursors.next))
  return value.mode === 'page' && isNumber(value.page) && isRecord(value.range) && isNumber(value.range.from) && isNumber(value.range.to) &&
    isRecord(value.nav.pages) && (value.nav.pages.prev === null || isNumber(value.nav.pages.prev)) && (value.nav.pages.next === null || isNumber(value.nav.pages.next))
}
function isWorkspace(value: unknown): boolean {
  return isRecord(value) && isString(value.id) && (value.shared === null || isRecord(value.shared)) && typeof value.hasSharedChanges === 'boolean' && Array.isArray(value.locales) && value.locales.every(item => isRecord(item) && isString(item.locale) && (item.values === null || isRecord(item.values)) && isNumber(item.required) && isNumber(item.complete) && Array.isArray(item.issues))
}
function isTranslationDetails(value: unknown): value is DashboardTranslationDetails { return isRecord(value) && isString(value.id) && Array.isArray(value.translations) && value.translations.every(isTranslation) }
function isFindResult(value: unknown): value is DashboardFindResult {
  return isRecord(value) && Array.isArray(value.results) && value.results.every(isDocument) && isPaginationResult(value.pagination) && isRecord(value.translations) && Object.values(value.translations).every(isNumber)
}
function isHierarchySnapshot(value: unknown): value is HierarchySnapshot {
  return isRecord(value) && (value.mode === 'global' || value.mode === 'per-locale') && isNumber(value.version) && Array.isArray(value.nodes) &&
    value.nodes.every(node => isRecord(node) && isString(node.id) && (node.parentId === null || isString(node.parentId)) && isNumber(node.rank) &&
      isString(node.title) && (node.icon === null || isString(node.icon)) && (node.path === null || isString(node.path)))
}
function isOrderingSnapshot(value: unknown): value is OrderingSnapshot {
  return isRecord(value) && isString(value.model) && isString(value.source) && isString(value.contextId) &&
    (value.mode === 'global' || value.mode === 'per-locale') && isNumber(value.version) && isNumber(value.total) &&
    (value.locale === undefined || isString(value.locale)) && Array.isArray(value.items) &&
    value.items.every(item => isRecord(item) && isString(item.id) && isString(item.rank) && /^-?\d+$/.test(item.rank))
}
function isOrderingSourcesSnapshot(value: unknown): value is OrderingSourcesSnapshot {
  return isRecord(value) && isString(value.model) && typeof value.enabled === 'boolean' && isNumber(value.version) && Array.isArray(value.sources) && value.sources.every(item => isRecord(item) && isString(item.key) && isString(item.label) && isString(item.contextModel) &&
    isString(item.field) && (item.direction === 'member-to-context' || item.direction === 'context-to-member') && typeof item.enabled === 'boolean')
}
function isOrderingContexts(value: unknown): value is { readonly contexts: readonly OrderingContext[]; readonly total: number } {
  return isRecord(value) && isNumber(value.total) && Array.isArray(value.contexts) && value.contexts.every(item => isRecord(item) && isString(item.id) && isString(item.title))
}
function isRevision(value: unknown): value is DashboardRevision { return isRecord(value) && isString(value.id) && isString(value.model) && isString(value.documentId) && (value.locale === undefined || isString(value.locale)) && isString(value.operation) && isNumber(value.version) && isString(value.createdAt) }
function isRevisionResult(value: unknown): value is DashboardRevisionResult { return isRecord(value) && Array.isArray(value.results) && value.results.every(isRevision) && isPaginationResult(value.pagination) }
function isActivityResult(value: unknown): value is DashboardActivityResult { return isRecord(value) && Array.isArray(value.results) && value.results.every(item => isRecord(item) && isString(item.id) && isString(item.action) && isString(item.createdAt) && isRecord(item.resource) && Array.isArray(item.changes)) && isPaginationResult(value.pagination) }
function isComparisonResult(value: unknown): value is DashboardComparisonResult {
  if (!isRecord(value) || !isRecord(value.left) || !isString(value.left.label) || !(value.left.snapshot === null || isRecord(value.left.snapshot)) || !isRecord(value.right) || !isString(value.right.label) || !(value.right.snapshot === null || isRecord(value.right.snapshot)) || !['all', 'shared', 'localized'].includes(String(value.scope)) || !isRecord(value.diff)) return false
  return Array.isArray(value.diff.changes) && Array.isArray(value.diff.changedFields) && value.diff.changedFields.every(isString) && typeof value.diff.comparable === 'boolean'
}
function isDashboardField(value: unknown): boolean {
  return isRecord(value) && isString(value.name) && isString(value.path) && isString(value.type) && isString(value.dataType) &&
    (value.previousName === undefined || value.type === 'identifier' && isString(value.previousName) && /^[A-Za-z][A-Za-z0-9]*$/.test(value.previousName)) &&
    (value.rendererModule === undefined || isString(value.rendererModule)) && typeof value.localized === 'boolean' && typeof value.required === 'boolean' &&
    (value.requiredWhen === undefined || isFieldCondition(value.requiredWhen)) &&
    (value.trackChanges === undefined || typeof value.trackChanges === 'boolean') &&
    (value.defaultFrom === undefined || isString(value.defaultFrom)) &&
    (value.filter === undefined || isRecord(value.filter) && isString(value.filter.sourceField) && isString(value.filter.targetField)) &&
    (value.variants === undefined || Array.isArray(value.variants) && value.variants.every(variant => isRecord(variant) && isString(variant.id) && isLocalizedText(variant.label) && ['string', 'number', 'boolean'].includes(String(variant.valueType)))) &&
    (value.admin === undefined || isDashboardFieldAdmin(value.admin, value.type)) &&
    (value.richTextFeatures === undefined || Array.isArray(value.richTextFeatures) && value.richTextFeatures.every(isString)) &&
    (value.excludedRichTextFeatures === undefined || Array.isArray(value.excludedRichTextFeatures) && value.excludedRichTextFeatures.every(item => item === 'table' || item === 'taskList')) &&
    (value.fields === undefined || Array.isArray(value.fields) && value.fields.every(isDashboardField)) &&
    (value.blocks === undefined || Array.isArray(value.blocks) && value.blocks.every(block => isRecord(block) && isString(block.id) &&
      (block.icon === undefined || ['text', 'media', 'quote', 'code', 'link', 'document'].includes(String(block.icon))) &&
      (block.summary === undefined || Array.isArray(block.summary) && block.summary.every(isString)) && Array.isArray(block.fields) && block.fields.every(isDashboardField)))
}
function isDashboardFieldAdmin(value: unknown, fieldType: string): boolean {
  if (!isRecord(value) || Object.keys(value).some(key => !['condition', 'conditionDescription', 'order', 'section', 'currency', 'readOnly', 'hidden', 'translate'].includes(key) &&
      !(fieldType === 'telephone' && ['preferredCountries', 'showFlags', 'format'].includes(key))) ||
    value.order !== undefined && (!isNumber(value.order) || !Number.isSafeInteger(value.order) || Math.abs(value.order) > 10_000) ||
    value.currency !== undefined && (fieldType !== 'number' || !isString(value.currency) || !/^[A-Za-z]{3}$/.test(value.currency)) ||
    value.translate !== undefined && typeof value.translate !== 'boolean' ||
    value.preferredCountries !== undefined && (!Array.isArray(value.preferredCountries) || !value.preferredCountries.every(code => isString(code) && /^[A-Z]{2}$/.test(code))) ||
    value.showFlags !== undefined && typeof value.showFlags !== 'boolean' ||
    value.format !== undefined && value.format !== 'national' && value.format !== 'international' ||
    value.readOnly !== undefined && typeof value.readOnly !== 'boolean' && !isFieldCondition(value.readOnly) || value.hidden !== undefined && typeof value.hidden !== 'boolean' ||
    value.conditionDescription !== undefined && !isString(value.conditionDescription)) return false
  if (value.section !== undefined && (!isRecord(value.section) || Object.keys(value.section).some(key => !['id', 'label', 'description', 'dashboardText'].includes(key)) ||
      !isString(value.section.id) || !/^[a-z][a-z0-9-]{0,62}$/.test(value.section.id) || !isString(value.section.label) ||
      value.section.description !== undefined && !isString(value.section.description) ||
      value.section.dashboardText !== undefined && (!isRecord(value.section.dashboardText) || Object.keys(value.section.dashboardText).some(key => key !== 'label' && key !== 'description') ||
        value.section.dashboardText.label !== undefined && !isLocalizedText(value.section.dashboardText.label) ||
        value.section.dashboardText.description !== undefined && !isLocalizedText(value.section.dashboardText.description)))) return false
  return value.condition === undefined ? value.conditionDescription === undefined : isFieldCondition(value.condition)
}

function isFieldCondition(input: unknown, depth = 0, budget = { left: 128 }): boolean {
  if (!isRecord(input) || depth > 12 || --budget.left < 0) return false
  const keys = Object.keys(input)
  if (keys.length === 1) {
    if ('not' in input) return isFieldCondition(input.not, depth + 1, budget)
    const children = input.and ?? input.or
    return Array.isArray(children) && children.length > 0 &&
      children.every(child => isFieldCondition(child, depth + 1, budget))
  }
  if (keys.length !== 2 || !isString(input.field) ||
    !/^(?:\$root\.)?[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(input.field)) return false
  const operator = keys.find(key => key !== 'field')!
  const operand = input[operator]
  switch (operator) {
    case 'equals': case 'notEquals': return isJsonPayload(operand)
    case 'in': case 'notIn': return Array.isArray(operand) && operand.length > 0 && operand.every(isJsonPayload)
    case 'contains': return isString(operand)
    case 'exists': return typeof operand === 'boolean'
    case 'greaterThan': case 'greaterThanOrEqual': case 'lessThan': case 'lessThanOrEqual': return Number.isFinite(operand)
    default: return false
  }
}
function isLocalizedText(value: unknown): boolean {
  return isString(value) || isRecord(value) && Object.values(value).length > 0 && Object.values(value).every(isString)
}
function isJsonPayload(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonPayload)
  return isRecord(value) && Object.values(value).every(isJsonPayload)
}
function isDashboardAdmin(value: unknown): boolean {
  return isRecord(value) &&
    (value.tabs === undefined || Array.isArray(value.tabs) && value.tabs.every(tab => isRecord(tab) && isString(tab.id) && isString(tab.label) &&
      (tab.description === undefined || isString(tab.description)) && Array.isArray(tab.fields) && tab.fields.every(isString))) &&
    (value.columns === undefined || Array.isArray(value.columns) && value.columns.every(column => isRecord(column) && isString(column.field) &&
      (column.label === undefined || isString(column.label)) && (column.visible === undefined || typeof column.visible === 'boolean') &&
      (column.thumbnail === undefined || isString(column.thumbnail)) &&
      (column.width === undefined || column.width === 'compact' || column.width === 'standard' || column.width === 'wide'))) &&
    (value.layout === undefined || Array.isArray(value.layout) && value.layout.every(element => isRecord(element) &&
      (['preview', 'statistic', 'badge', 'progress'].includes(String(element.type)) && isString(element.id) && isString(element.field) && isLocalizedText(element.label) ||
       element.type === 'row' && (element.legend === undefined || isLocalizedText(element.legend)) && (element.collapsible === undefined || typeof element.collapsible === 'boolean') && (element.aside === undefined || element.aside === true) && Array.isArray(element.fields) && element.fields.length >= 1 && element.fields.length <= 4 && element.fields.every(isString) ||
       element.type === 'heading' && isString(element.id) && isString(element.label) && (element.description === undefined || isString(element.description)) ||
       element.type === 'divider' && isString(element.id) ||
       element.type === 'notice' && isString(element.id) && isString(element.title) && isString(element.body) ||
       element.type === 'extension' && isString(element.id) && isString(element.extension) && (element.props === undefined || isJsonPayload(element.props)))))
}
function isDashboardModel(value: unknown): boolean {
  return isRecord(value) && isString(value.id) && isString(value.label) && typeof value.singleton === 'boolean' &&
    (value.searchable === undefined || typeof value.searchable === 'boolean') && ['none', 'field', 'document'].includes(String(value.localization)) &&
    (value.admin === undefined || isDashboardAdmin(value.admin)) &&
    (value.effectiveLocales === undefined || Array.isArray(value.effectiveLocales) && value.effectiveLocales.every(isString)) &&
    (value.localePolicy === undefined || isModelLocalePolicy(value.localePolicy)) &&
    (value.upload === undefined || isRecord(value.upload) && Array.isArray(value.upload.mimeTypes) && value.upload.mimeTypes.every(isString) &&
      (value.upload.destinations === undefined || Array.isArray(value.upload.destinations) && value.upload.destinations.every(isString)) &&
      (value.upload.defaultDestination === undefined || isString(value.upload.defaultDestination) &&
        Array.isArray(value.upload.destinations) && value.upload.destinations.includes(value.upload.defaultDestination)) &&
      isNumber(value.upload.maxSizeBytes)) &&
    Array.isArray(value.fields) && value.fields.every(isDashboardField)
}
interface CheckpointResponse { checkpoint: { name: string; createdAt: string; creator?: string } | null }
function isCheckpointResponse(value: unknown): value is CheckpointResponse {
  if (!isRecord(value)) return false
  const checkpoint = value.checkpoint
  return checkpoint === null || isRecord(checkpoint) && isString(checkpoint.name) && isString(checkpoint.createdAt)
    && (checkpoint.creator === undefined || isString(checkpoint.creator))
}

function isAuthenticationEnvelope(value: unknown): value is { authentication: AuthenticationState; projectInitialized: boolean; setupAvailable: boolean } {
  return isRecord(value) && !('models' in value) && isRecord(value.authentication) && isString(value.authentication.status) &&
    typeof value.authentication.recovery === 'boolean' && typeof value.authentication.emailOtp === 'boolean' &&
    typeof value.projectInitialized === 'boolean' && typeof value.setupAvailable === 'boolean'
}

type Team = NonNullable<DashboardBootstrap['teamActivity']>
function isTeamActivity(people: unknown): people is Team {
  return Array.isArray(people) && people.every(person =>
      isRecord(person) && isString(person.name) && isString(person.id) &&
      (person.avatar === undefined || isString(person.avatar)) &&
      (person.lastActive === undefined || isString(person.lastActive) && Number.isFinite(Date.parse(person.lastActive))))
}

function isBootstrap(value: unknown): value is DashboardBootstrap {
  if (!isRecord(value) || !isProjectLocalizationState(value.project)) return false
  const project = value.project
  return (value.avatars === undefined || typeof value.avatars === 'boolean') &&
    (value.teamActivity === undefined || isTeamActivity(value.teamActivity)) &&
    (value.comments === undefined || typeof value.comments === 'boolean') &&
    (value.dashboardModules === undefined || Array.isArray(value.dashboardModules) && value.dashboardModules.every(isString)) &&
    (value.jobs === undefined || Array.isArray(value.jobs) && value.jobs.every(job => isRecord(job) && isString(job.name) &&
      (job.owner === undefined || isString(job.owner)) && typeof job.adminInput === 'boolean')) &&
    (value.queryPlayground === undefined || typeof value.queryPlayground === 'boolean') &&
    (value.queryPlaygroundScope === undefined || isString(value.queryPlaygroundScope)) &&
    (value.workspaceIdentity === undefined || isString(value.workspaceIdentity)) &&
    (value.dashboardSearch === undefined || typeof value.dashboardSearch === 'boolean') &&
    (value.dashboardEditorialFeed === undefined || typeof value.dashboardEditorialFeed === 'boolean') &&
    (value.jobStorage === undefined || typeof value.jobStorage === 'boolean') &&
    (value.serverMediaProcessing === undefined || typeof value.serverMediaProcessing === 'boolean') &&
    (value.uploadTransport === undefined || isRecord(value.uploadTransport) && isString(value.uploadTransport.id)) &&
    (value.recoveryIdentity === undefined || isString(value.recoveryIdentity)) &&
    (value.mutationsAllowed === undefined || typeof value.mutationsAllowed === 'boolean') &&
    (value.permanentDeletionAllowed === undefined || typeof value.permanentDeletionAllowed === 'boolean') &&
    (value.translationAvailable === undefined || typeof value.translationAvailable === 'boolean') &&
    (value.backgroundContentTransfer === undefined || typeof value.backgroundContentTransfer === 'boolean') &&
    typeof value.projectInitialized === 'boolean' && typeof value.setupAvailable === 'boolean' &&
    value.projectInitialized === project.initialized && (!value.projectInitialized || !value.setupAvailable) &&
    Array.isArray(value.locales) && value.locales.every(isString) && value.locales.length === project.locales.length &&
    value.locales.every((code, index) => code === project.locales[index]?.code) &&
    value.defaultLocale === project.defaultLocale && Array.isArray(value.models) && value.models.every(isDashboardModel)
}

function isUploadTransfer(value: unknown): value is UploadTransfer {
  if (!isRecord(value) || !isString(value.model) || !isDocumentId(value.id) || !isString(value.ticket) || value.ticket.length > 8192 ||
    !isString(value.filename) || !isString(value.contentType) || !isNumber(value.size) || !isString(value.expiresAt) || !Number.isFinite(Date.parse(value.expiresAt)) || !isString(value.endpoint) || (value.protocolVersion !== 1 && value.protocolVersion !== 2) ||
    value.sourceFingerprint !== undefined && (!isString(value.sourceFingerprint) || value.sourceFingerprint.length > 512)) return false
  try {
    const url = new URL(value.endpoint)
    const validUrl = (url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) && !url.username && !url.password && !url.search && !url.hash
    const multipart = value.multipart
    return validUrl && (value.protocolVersion === 1 ? multipart === undefined : isRecord(multipart) &&
      typeof multipart.partSize === 'number' && Number.isSafeInteger(multipart.partSize) && multipart.partSize >= 5 * 1024 * 1024 &&
      typeof multipart.partCount === 'number' && Number.isSafeInteger(multipart.partCount) && multipart.partCount >= 1 && multipart.partCount <= 10_000)
  } catch { return false }
}

function isMultipartResume(value: unknown): value is { partSize: number; partCount: number; completedParts: readonly number[]; finalizing?: true } {
  if (!isRecord(value) || typeof value.partSize !== 'number' || typeof value.partCount !== 'number' ||
    value.finalizing !== undefined && value.finalizing !== true) return false
  const { partSize, partCount, completedParts } = value
  return Number.isSafeInteger(partSize) && partSize >= 5 * 1024 * 1024 &&
    Number.isSafeInteger(partCount) && partCount >= 1 && partCount <= 10_000 &&
    Array.isArray(completedParts) && completedParts.every(part => Number.isSafeInteger(part) && part >= 1 && part <= partCount)
}

function isUploadReceipt(value: unknown): value is { receipt: string } {
  return isRecord(value) && isString(value.receipt) && value.receipt.length > 0 && value.receipt.length <= 8192
}

function isContentLocale(value: unknown): value is ContentLocale {
  return isRecord(value) && isString(value.code) && isString(value.label) && (value.direction === 'ltr' || value.direction === 'rtl') &&
    (value.flag === undefined || /^[A-Z]{2}$/.test(String(value.flag)))
}

function isProjectLocalizationState(value: unknown): value is ProjectLocalizationState {
  return isRecord(value) && typeof value.initialized === 'boolean' &&
    (value.projectName === undefined || isString(value.projectName)) && (value.defaultLocale === undefined || isString(value.defaultLocale)) &&
    (value.initializedAt === undefined || isString(value.initializedAt)) && Array.isArray(value.locales) && value.locales.every(isContentLocale) &&
    Array.isArray(value.modelLocaleSelections) && value.modelLocaleSelections.every(item => isRecord(item) && isString(item.model) &&
      Array.isArray(item.locales) && item.locales.length > 0 && item.locales.every(isString)) &&
    (!value.initialized || isString(value.projectName) && isString(value.defaultLocale) && value.locales.some(locale => locale.code === value.defaultLocale))
}

function isModelLocalePolicy(value: unknown): value is ModelLocalePolicy {
  return isRecord(value) && (value.mode === 'all' || value.mode === 'selected' && Array.isArray(value.locales) &&
    value.locales.length > 0 && value.locales.every(isString))
}

function isModelLocalePolicyResult(value: unknown): value is ModelLocalePolicyResult {
  return isRecord(value) && isModelLocalePolicy(value.policy) && Array.isArray(value.effectiveLocales) && value.effectiveLocales.every(isString)
}

function isModelLocalePolicyEntry(value: unknown): value is ModelLocalePolicyEntry {
  return isRecord(value) && isString(value.model) && isModelLocalePolicy(value.policy) &&
    Array.isArray(value.effectiveLocales) && value.effectiveLocales.every(isString)
}

function isEditorialFeed(value: unknown): value is { entries: readonly EditorialFeedEntry[] } {
  return isRecord(value) && Array.isArray(value.entries) && value.entries.every(row =>
    isRecord(row) && isString(row.model) && isDocumentId(row.id) &&
    isString(row.occurredAt) && Number.isFinite(Date.parse(row.occurredAt)) &&
    (row.locale === undefined || isString(row.locale)) && (row.title === undefined || isString(row.title)) &&
    (row.status === undefined || row.status === 'draft' || row.status === 'modified' || row.status === 'published'))
}

function isAssetPage(value: unknown): value is import('@aonida/sdk/contracts').Paginated<{ document: import('aonida/contracts/dashboard').DashboardDocument; metadata: DashboardMediaMetadata }, Pagination> {
  return isRecord(value) && isPaginationResult(value.pagination) && Array.isArray(value.results) &&
    value.results.every(item => isRecord(item) && isDocument(item.document) && isMediaMetadata(item.metadata))
}

function isMediaCatalog(value: unknown): value is MediaCatalogPage {
  return isRecord(value) && Array.isArray(value.results) && isPaginationResult(value.pagination) &&
    value.results.every(row => isRecord(row) && isString(row.id) && isString(row.model) &&
      isString(row.filename) && isString(row.createdAt) && (row.file === null || isRecord(row.file) &&
        isString(row.file.filename) && isString(row.file.contentType) && isNumber(row.file.size)))
}
function isMediaUsage(value: unknown): value is MediaUsagePage {
  return isRecord(value) && typeof value.ready === 'boolean' &&
    (value.retirement === undefined || value.retirement === 'blocked' || value.retirement === 'incomplete' ||
      value.retirement === 'history-only' || value.retirement === 'unused') &&
    (value.pinned === undefined || isNumber(value.pinned) && Number.isSafeInteger(value.pinned) && value.pinned >= 0) &&
    ['total', 'documents', 'working', 'published', 'historical', 'posters'].every(key => isNumber(value[key])) &&
    Array.isArray(value.docs) && value.docs.every(row => isRecord(row) && isString(row.occurrenceId) && isString(row.model) && isString(row.id) &&
      (row.pinned === undefined || typeof row.pinned === 'boolean') &&
      (row.sourceVersion === undefined || isString(row.sourceVersion) && /^[a-f0-9]{64}$/.test(row.sourceVersion)) &&
      isString(row.recordId) && isString(row.path) && ['working', 'published', 'revision'].includes(String(row.scope)))
}
function isMediaRetirementReview(value: unknown): value is MediaRetirementReview {
  return isRecord(value) && isString(value.model) && isString(value.id) && isRecord(value.actor) &&
    (value.actor.type === 'user' || value.actor.type === 'system' || value.actor.type === 'integration') && isString(value.actor.id) &&
    value.scope === 'media.permanent-delete' && isNumber(value.expectedVersion) && Number.isSafeInteger(value.expectedVersion) && value.expectedVersion >= 0 &&
    (value.expectedSourceVersion === undefined || isString(value.expectedSourceVersion) && /^[a-f0-9]{64}$/.test(value.expectedSourceVersion)) &&
    (value.status === 'blocked' || value.status === 'incomplete' || value.status === 'history-only' || value.status === 'unused') && isRecord(value.evidence) &&
    (value.evidence.referenceIndex === 'complete' || value.evidence.referenceIndex === 'incomplete') &&
    (value.evidence.assetVersion === 'verified' || value.evidence.assetVersion === 'incomplete') &&
    (value.evidence.currentSource === 'verified' || value.evidence.currentSource === 'incomplete') &&
    (value.evidence.retainedSources === 'none' || value.evidence.retainedSources === 'verified' || value.evidence.retainedSources === 'incomplete') &&
    isString(value.impactToken) && /^[a-f0-9]{64}$/.test(value.impactToken)
}
function isManagementMediaRetirementConfirmationResponse(value: unknown): value is { contractVersion: 1; result: MediaRetirementConfirmation } {
  if (!isRecord(value) || value.contractVersion !== 1 || !isRecord(value.result)) return false
  const { current, confirmed, reason } = value.result
  if (!isMediaRetirementReview(current)) return false
  return confirmed === true ? reason === undefined && (current.status === 'history-only' || current.status === 'unused')
    : confirmed === false && (reason === 'changed' || reason === 'blocked' || reason === 'incomplete')
}
function isMediaRetirementRevalidation(value: unknown): value is MediaRetirementRevalidation {
  return isRecord(value) && typeof value.unchanged === 'boolean' && isMediaRetirementReview(value.current)
}
function isManagementMediaRetirementResponse(value: unknown): value is { contractVersion: 1; review: MediaRetirementReview } {
  return isRecord(value) && value.contractVersion === 1 && isMediaRetirementReview(value.review)
}
function isManagementMediaRetirementRevalidationResponse(value: unknown): value is { contractVersion: 1; result: MediaRetirementRevalidation } {
  return isRecord(value) && value.contractVersion === 1 && isMediaRetirementRevalidation(value.result)
}
function isMediaDeletion(value: unknown): value is { results: readonly MediaDeleteResult[] } {
  return isRecord(value) && Array.isArray(value.results) && value.results.every(row => isRecord(row) && isString(row.model) &&
    isString(row.id) && ['deleted', 'pending', 'blocked', 'failed'].includes(String(row.status)))
}

function isPublicationSchedule(value: unknown): value is DashboardPublicationSchedule {
  return isRecord(value) && isString(value.id) && isString(value.model) && isString(value.documentId) &&
    Array.isArray(value.locales) && value.locales.every(isString) && ['publish', 'unpublish'].includes(String(value.action)) &&
    isString(value.startsAt) && isString(value.timeZone) && isNumber(value.expectedVersion) && typeof value.includeShared === 'boolean' &&
    ['scheduled', 'publishing', 'active', 'unpublishing', 'completed', 'failed', 'conflict', 'expired', 'cancelled', 'modifying'].includes(String(value.status)) &&
    isString(value.createdBy) && isString(value.createdAt) && isString(value.updatedAt) && isNumber(value.version) && isNumber(value.generation) &&
    (value.endsAt === undefined || isString(value.endsAt)) && (value.failure === undefined || isRecord(value.failure) && isString(value.failure.code) && isString(value.failure.message))
}

interface ReleaseFinding {
  model: string
  documentId: string
  scope: 'shared' | 'localized'
  locale?: string
  field: string
  code: string
  severity: 'blocking' | 'warning' | 'info'
  message: string
}

interface ReleaseReviewResponse {
  release: DashboardContentRelease
  review: { ready: boolean; issues: readonly string[]; findings?: readonly ReleaseFinding[] }
}

function isReleaseFinding(item: unknown): item is ReleaseFinding {
  return isRecord(item) && isString(item.model) && isString(item.documentId) &&
    (item.scope === 'shared' || item.scope === 'localized') && (item.locale === undefined || isString(item.locale)) &&
    isString(item.field) && isString(item.code) && isString(item.message) &&
    (item.severity === 'blocking' || item.severity === 'warning' || item.severity === 'info')
}

function isContentRelease(value: unknown): value is DashboardContentRelease {
  return isRecord(value) && (value.campaignCount === undefined || isNumber(value.campaignCount) &&
    Number.isInteger(value.campaignCount) && value.campaignCount >= 0 && value.campaignCount <= 100) && isString(value.id) && isString(value.name) &&
    ['draft','scheduled','executing','completed','failed','conflict','cancelled','archived'].includes(String(value.status)) &&
    Array.isArray(value.entries) && value.entries.every(entry => isRecord(entry) && isString(entry.model) && isString(entry.documentId) &&
      ['publish','unpublish'].includes(String(entry.operation)) && Array.isArray(entry.locales) && entry.locales.every(isString) &&
      isNumber(entry.expectedVersion) && typeof entry.includeShared === 'boolean') && isString(value.createdBy) &&
    isNumber(value.version) && isString(value.createdAt) && isString(value.updatedAt) &&
    (value.scheduledAt === undefined || isString(value.scheduledAt)) &&
    (value.history === undefined || Array.isArray(value.history) && value.history.every(item => isRecord(item) && isString(item.id) && ['running','succeeded','failed','conflict','cancelled'].includes(String(item.status)) && isString(item.startedAt))) &&
    (value.failure === undefined || isRecord(value.failure) && isString(value.failure.code) && isString(value.failure.message))
}

function isCalendarEvent(value: unknown): value is DashboardCalendarEvent {
  return isRecord(value) && isString(value.id) && ['publish', 'unpublish', 'release'].includes(String(value.type)) &&
    isString(value.title) && isString(value.at) && isString(value.timeZone) && isString(value.status) &&
    Array.isArray(value.models) && value.models.every(isString) && Array.isArray(value.locales) && value.locales.every(isString) &&
    (value.model === undefined || isString(value.model)) && (value.documentId === undefined || isString(value.documentId)) &&
    (value.documentTitle === undefined || isString(value.documentTitle)) && (value.scheduleId === undefined || isString(value.scheduleId)) &&
    (value.releaseId === undefined || isString(value.releaseId)) && (value.version === undefined || isNumber(value.version)) &&
    (value.boundary === undefined || value.boundary === 'start' || value.boundary === 'end')
}

function commentPath(model: string, id: string, input: Readonly<Record<string, string | number>>): string {
  const search = new URLSearchParams(Object.entries(input).map(([key, value]) => [key, String(value)]))
  return `/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/comments?${search}`
}

function isCommentPage(value: unknown): value is CommentPage<unknown> {
  return isRecord(value) && Array.isArray(value.items) && (value.next === null || isNumber(value.next))
}

function isCommentAnchor(value: unknown): value is CommentAnchor {
  if (!isRecord(value)) return false
  if (value.scope === 'document') return true
  return Array.isArray(value.path) && value.path.length > 0 && value.path.every(isString) &&
    (value.scope === 'shared' || value.scope === 'localized' && isString(value.locale))
}

function isCommentHighlight(value: unknown): value is CommentHighlight {
  if (!isRecord(value) || !isString(value.threadId) || !isCommentAnchor(value.anchor) ||
    value.anchor.scope === 'document' || !isRecord(value.range)) return false
  const { sourceVersion, sourceUpdatedAt, start, end, quote } = value.range
  const point = (entry: unknown) => isRecord(entry) && isString(entry.blockId) && isNumber(entry.offset)
  return isNumber(sourceVersion) && isString(sourceUpdatedAt) && isString(quote) && point(start) && point(end)
}

function isJobResponse(value: unknown): value is { readonly job: JobExecution } {
  return isRecord(value) && isJobExecution(value.job)
}

function isJobExecution(job: unknown): job is JobExecution {
  return isRecord(job) && isString(job.id) && isString(job.name) && isString(job.scheduledAt) &&
    isNumber(job.attempts) && Number.isSafeInteger(job.attempts) && job.attempts >= 0 &&
    (job.priority === undefined || isNumber(job.priority) && Number.isInteger(job.priority) && job.priority >= 0 && job.priority <= 10) &&
    (job.retryAvailable === undefined || typeof job.retryAvailable === 'boolean') &&
    isString(job.status) && ['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(job.status)
}

function isCommentIdentity(value: unknown): value is CommentIdentity {
  return isRecord(value) && isString(value.id) && isString(value.name)
}

function isCommentEntry(value: unknown): value is CommentEntry {
  return isRecord(value) && isString(value.id) && isCommentIdentity(value.author) && isString(value.createdAt) &&
    (value.editedAt === null || isString(value.editedAt)) && isNumber(value.version) && Array.isArray(value.content) && value.content.every(part => isRecord(part) &&
      (part.type === 'text' && isString(part.text) || part.type === 'mention' && isString(part.id) && isString(part.label))) &&
      (value.replyToCommentId === undefined || isString(value.replyToCommentId)) &&
      (value.replyReference === undefined || value.replyReference === null || isRecord(value.replyReference) &&
        isString(value.replyReference.authorName) && isString(value.replyReference.excerpt))
}

function isCommentThreadView(value: unknown): value is CommentThreadView {
  return isRecord(value) && isString(value.id) && isCommentAnchor(value.anchor) && isCommentEntry(value.root) &&
    isNumber(value.replies) && isString(value.label) && typeof value.unavailable === 'boolean' && isNumber(value.version) &&
    (value.resolvedAt === null || isString(value.resolvedAt)) && (value.resolvedBy === null || isCommentIdentity(value.resolvedBy)) &&
    (value.writable === undefined || typeof value.writable === 'boolean')
}

function isEditorPresence(value: unknown): value is EditorPresence {
  return isRecord(value) && isCommentIdentity(value.actor) &&
    (value.locale === null || isString(value.locale)) &&
    (value.fieldPath === null || Array.isArray(value.fieldPath) && value.fieldPath.every(isString)) &&
    value.activity === 'editing' && isString(value.updatedAt) && isString(value.expiresAt)
}

function isNotificationRecord(value: unknown): value is import('@aonida/modules/browser').NotificationRecord {
  return isRecord(value) && isString(value.id) && isString(value.type) && isString(value.category) && isRecord(value.data) &&
    (value.actorId === null || isString(value.actorId)) && (value.resource === null || isRecord(value.resource)) &&
    (value.groupKey === null || isString(value.groupKey)) && isString(value.createdAt) && (value.readAt === null || isString(value.readAt))
}
function isNotificationPage(value: unknown): value is NotificationPage {
  return isRecord(value) && Array.isArray(value.items) && value.items.every(isNotificationRecord) &&
    (value.nextCursor === null || isString(value.nextCursor)) && isNumber(value.unreadCount)
}
function isNotificationPreference(value: unknown): value is NotificationPreference {
  return isRecord(value) && isString(value.category) && isNotificationTransport(value.channel) && typeof value.enabled === 'boolean'
}
function isNotificationTypeInfo(value: unknown): value is NotificationTypeInfo {
  return isRecord(value) && isString(value.name) && isString(value.category) && Array.isArray(value.channels) &&
    value.channels.length > 0 && value.channels.every(isNotificationTransport) &&
    typeof value.optional === 'boolean' && isString(value.messageKey)
}

function integrityQuery(input: Record<string, unknown>): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(input)) if (value !== undefined) params.set(key,
    value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value))
  return params
}

function integrityPath(model: string, id: string, input: Record<string, unknown>): string {
  return `/models/${encodeURIComponent(model)}/documents/${encodeURIComponent(id)}/integrity?${integrityQuery(input)}`
}

function isFieldIssue(value: unknown): value is import('@aonida/modules/browser').FieldIssue {
  return isRecord(value) && isString(value.documentId) && isString(value.field) && isString(value.message) &&
    ['shared', 'localized'].includes(String(value.scope)) &&
    ['REQUIRED_FIELD', 'INVALID_FIELD', 'REFERENCE_UNAVAILABLE', 'REFERENCE_NOT_PUBLISHED', 'REFERENCE_UNSUPPORTED',
      'MEDIA_UNAVAILABLE', 'TRANSLATION_MISSING', 'TRANSLATION_REVIEW_NEEDED', 'QUALITY_RULE'].includes(String(value.code)) &&
    (value.validation === undefined || isFieldValidation(value.validation))
}

function isIntegrityIssue(value: unknown): value is IntegrityIssue {
  return isFieldIssue(value) && 'severity' in value && (value.severity === 'blocking' || value.severity === 'warning' || value.severity === 'info')
}

function isPurgeHistory(value: unknown): value is NonNullable<ImpactResult['permanentDeletion']> {
  const count = (entry: unknown) => typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 0
  return isRecord(value) && [value.revisions, value.checkpoints, value.comments, value.threads].every(count) &&
    (value.historicalReferences === undefined || count(value.historicalReferences))
}

function isDependency(value: unknown): value is Dependency {
  return isRecord(value) && ['draft', 'published'].includes(String(value.stage)) && ['shared', 'localized'].includes(String(value.scope)) &&
    ['relationship', 'link', 'media'].includes(String(value.kind)) &&
    [value.model, value.id, value.path, value.sourceModel, value.sourceId, value.sourceTitle].every(isString)
}
