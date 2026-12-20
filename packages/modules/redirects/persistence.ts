/** Module-owned redirect persistence. Every graph mutation must hold the transaction-scoped graph lock. */
export interface RedirectDatabaseOperations {
  lockGraph(): Promise<void>
  findScopeByKey(key: string): Promise<RedirectScopeRecord | null>
  findScopeById(id: string): Promise<RedirectScopeRecord | null>
  listScopes(): Promise<readonly RedirectScopeRecord[]>
  createScope(input: RedirectScopeInput): Promise<RedirectScopeRecord>
  updateScope(id: string, input: Omit<RedirectScopeInput, 'key'>, expectedUpdatedAt: string): Promise<RedirectScopeRecord | null>
  deleteScope(id: string): Promise<boolean>
  countScopeRules(id: string): Promise<number>
  findBySource(scopeId: string, sourcePath: string): Promise<RedirectRecord | null>
  findGraphTarget(scopeId: string, sourcePath: string): Promise<Pick<RedirectRecord, 'id' | 'destinationPath' | 'enabled'> | null>
  findById(id: string): Promise<RedirectRecord | null>
  resolve(scopeKey: string, sourcePath: string): Promise<{ readonly scopeFound: boolean; readonly redirect: Pick<RedirectRecord, 'destinationPath' | 'statusCode'> | null }>
  list(input: Omit<RedirectListQuery, 'pagination'> & { readonly window: import('aonida/database/postgres/pagination').WindowRequest }): Promise<import('@aonida/sdk/contracts').Paginated<RedirectRecord, import('@aonida/sdk/contracts').PaginationInput>>
  create(input: RedirectRecordInput): Promise<RedirectRecord>
  update(id: string, input: RedirectRecordInput, expectedUpdatedAt?: string): Promise<RedirectRecord | null>
  delete(id: string): Promise<boolean>
  isReadCommitted(): Promise<boolean>
}
export interface RedirectScopeRecord {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly description?: string
  readonly createdAt: string
  readonly updatedAt: string
}
export interface RedirectScopeInput {
  readonly key: string
  readonly name: string
  readonly description?: string
}
export interface RedirectRecord {
  readonly id: string
  readonly scopeId: string
  readonly scopeKey: string
  readonly scopeName: string
  readonly sourcePath: string
  readonly destinationPath: string
  readonly statusCode: 301 | 302
  readonly enabled: boolean
  readonly origin: 'manual' | 'automatic'
  readonly notes?: string
  readonly createdAt: string
  readonly updatedAt: string
}
export interface RedirectRecordInput {
  readonly scopeId: string
  readonly sourcePath: string
  readonly destinationPath: string
  readonly statusCode: 301 | 302
  readonly enabled: boolean
  readonly origin: 'manual' | 'automatic'
  readonly notes?: string
}
export interface RedirectListQuery {
  readonly scopeId?: string
  readonly query?: string
  readonly statusCode?: 301 | 302
  readonly origin?: 'manual' | 'automatic'
  readonly enabled?: boolean
  readonly sort?: 'source-asc' | 'source-desc' | 'updated-asc' | 'updated-desc'
  readonly pagination?: import('@aonida/sdk/contracts').PaginationInput
}
