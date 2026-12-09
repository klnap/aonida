/** Private transfer artifact metadata. The bytes remain in a durable private storage adapter. */
export interface TransferArtifactRecord {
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

export interface TransferArtifactDatabaseOperations {
  create(input: TransferArtifactRecord): Promise<void>
  get(input: { readonly jobId: string; readonly ownerId: string; readonly purpose: 'input' | 'output' }): Promise<TransferArtifactRecord | null>
  delete(id: string): Promise<boolean>
  listExpired(now: string, limit: number): Promise<readonly TransferArtifactRecord[]>
}
