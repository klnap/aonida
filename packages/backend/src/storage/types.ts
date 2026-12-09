export interface StorageCapabilities {
  readonly rangeReads: boolean
  readonly directUpload: boolean
  /** Named protocols that can place bytes into this provider without routing the body through the CMS. */
  readonly directUploadProtocols?: readonly string[]
  readonly imageTransformations: boolean
  readonly videoTransformations: boolean
  readonly signedDelivery: boolean
  /** True when stable provider URLs are readable without CMS authorization. Omit when the provider cannot attest either way. */
  readonly publiclyReadable?: boolean
}

export interface StoragePutInput {
  /** Opaque CMS staging identity. A provider may return its own stable key from put(). */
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

export interface StorageAdapter {
  readonly id: string
  readonly capabilities: StorageCapabilities
  /** Provider coordinates needed to bind an explicit direct-upload ticket. Never returned to the browser. */
  readonly directUploadContext?: Readonly<Record<string, string>>
  /** True only when deployment explicitly guarantees this provider uses durable storage. */
  readonly durable?: boolean
  put(input: StoragePutInput): Promise<StorageObjectMetadata>
  get(input: StorageGetInput): Promise<StorageObjectBody | null>
  stat(key: string): Promise<StorageObjectMetadata | null>
  /** Optional inventory for reporting unjournaled objects without deleting them. */
  listKeys?(): AsyncIterable<string>
  /** Idempotently remove this provider-owned reference. Shared or externally owned objects must be retained. */
  delete(key: string): Promise<void>
}

/** Public implementation contract for custom binary storage providers. */
export type StorageProvider = StorageAdapter
