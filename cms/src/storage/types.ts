export interface StorageCapabilities {
  readonly rangeReads: boolean
  readonly directUpload: boolean
  readonly imageTransformations: boolean
  readonly videoTransformations: boolean
  readonly signedDelivery: boolean
}

export interface StoragePutInput {
  readonly key: string
  readonly body: ReadableStream<Uint8Array>
  readonly contentType: string
  readonly filename: string
  readonly maxBytes: number
  readonly width?: number
  readonly height?: number
}

export interface StorageObjectMetadata {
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
  put(input: StoragePutInput): Promise<StorageObjectMetadata>
  get(input: StorageGetInput): Promise<StorageObjectBody | null>
  stat(key: string): Promise<StorageObjectMetadata | null>
  /** Optional inventory for reporting unjournaled objects without deleting them. */
  listKeys?(): AsyncIterable<string>
  delete(key: string): Promise<void>
}
