/** Private transfer artifact metadata. The bytes remain in a durable private storage adapter. */
export interface ImportExportArtifactRecord {
  readonly id: string
  readonly jobId: string
  readonly ownerId: string
  readonly storageId: string
  readonly storageKey: string
  readonly purpose: 'input' | 'output'
  readonly filename: string
  readonly contentType: string
  readonly size: number
  readonly expiresAt: string
}

export interface ImportExportArtifactDatabaseOperations {
  create(input: ImportExportArtifactRecord): Promise<void>
  get(input: { readonly jobId: string; readonly ownerId: string; readonly purpose: 'input' | 'output' }): Promise<ImportExportArtifactRecord | null>
  /** Replace the reserved staging key only if the artifact still owns it. */
  bindStorageKey?(id: string, stagingKey: string, storageKey: string): Promise<boolean>
  delete(id: string): Promise<boolean>
  listExpired(now: string, limit: number): Promise<readonly ImportExportArtifactRecord[]>
}
