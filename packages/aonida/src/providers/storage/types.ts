export interface StorageCapabilities {
  readonly rangeReads: boolean
  readonly directUpload: boolean
  /** Named protocols that can place bytes into this provider without routing the body through the application. */
  readonly directUploadProtocols?: readonly string[]
  readonly imageTransformations: boolean
  readonly videoTransformations: boolean
  readonly signedDelivery: boolean
  /** True when stable provider URLs are readable without application authorization. Omit when the provider cannot attest either way. */
  readonly publiclyReadable?: boolean
}

export interface StoragePutInput {
  /** Opaque application staging identity. A provider may return its own stable key from put(). */
  readonly key: string
  readonly body: ReadableStream<Uint8Array>
  readonly contentType: string
  readonly filename: string
  readonly maxBytes: number
  readonly width?: number
  readonly height?: number
}

export interface StorageObjectMetadata {
  /** Stable provider-scoped identity used by all subsequent provider calls. */
  readonly key: string
  readonly contentType: string
  readonly filename: string
  readonly size: number
  readonly createdAt: string
  readonly width?: number
  readonly height?: number
}

export interface StorageGetInput {
  readonly key: string
  readonly start?: number
  readonly end?: number
}

export interface StorageObjectBody extends StorageObjectMetadata {
  readonly body: ReadableStream<Uint8Array>
  readonly start: number
  readonly end: number
}

export interface StorageMultipartPart {
  readonly partNumber: number
  readonly size: number
  /** Provider returned the opaque evidence used only for the server-side completion call. */
  readonly etag: string
}

export interface StorageMultipartOperations {
  create(input: { readonly key: string; readonly contentType: string; readonly filename: string }): Promise<string>
  uploadPart(input: { readonly key: string; readonly uploadId: string; readonly partNumber: number; readonly size: number; readonly body: ReadableStream<Uint8Array> }): Promise<StorageMultipartPart>
  listParts(input: { readonly key: string; readonly uploadId: string }): Promise<readonly StorageMultipartPart[]>
  complete(input: { readonly key: string; readonly uploadId: string; readonly parts: readonly StorageMultipartPart[] }): Promise<void>
  abort(input: { readonly key: string; readonly uploadId: string }): Promise<void>
}

export interface StorageAdapter {
  /** Optional read-only Doctor check. Reject on failure and stop pending work on abort. */
  probe?(signal: AbortSignal): Promise<void>
  /** Optional isolated namespace. Its keys must never address managed objects. */
  readonly raw?: StorageAdapter
  readonly id: string
  readonly capabilities: StorageCapabilities
  readonly multipart?: StorageMultipartOperations
  /** Provider coordinates needed to bind an explicit direct-upload ticket. Never returned to the browser. */
  readonly directUploadContext?: Readonly<Record<string, string>>
  /** True only when deployment explicitly guarantees this provider uses durable storage. */
  readonly durable?: boolean
  put(input: StoragePutInput): Promise<StorageObjectMetadata>
  get(input: StorageGetInput): Promise<StorageObjectBody | null>
  /** Issue HTTPS read access to this immutable object only. Never log the returned bearer URL. */
  signRead?(input: { readonly key: string; readonly expiresAt: number }): Promise<{
    readonly key: string; readonly url: string; readonly expiresAt: number
  }>
  stat(key: string): Promise<StorageObjectMetadata | null>
  /** Optional inventory for reporting unjournaled objects without deleting them. */
  listKeys?(): AsyncIterable<string>
  /** Idempotently remove this provider-owned reference. Shared or externally owned objects must be retained. */
  delete(key: string): Promise<void>
  /** Release provider-owned clients or connections when the application closes. */
  close?(): void | Promise<void>
}

/** Public implementation contract for custom binary storage providers. */
export type StorageProvider = StorageAdapter
/** Application storage map. Composition supplies `media`; other purpose names are optional. */
export type StorageInstances = Readonly<Record<string, StorageAdapter | undefined>>

export interface StorageAPI<Name extends string = string> {
  put(key: string, data: Uint8Array | ReadableStream<Uint8Array>, options?: { readonly contentType?: string; readonly filename?: string }): Promise<StorageObjectMetadata>
  get(key: string, options?: { readonly start?: number; readonly end?: number }): Promise<StorageObjectBody | null>
  exists(key: string): Promise<boolean>
  stat(key: string): Promise<StorageObjectMetadata | null>
  delete(key: string): Promise<void>
  list(options?: { readonly limit?: number; readonly after?: string }): AsyncIterable<string>
  use(name: Name): StorageAPI<Name>
}
