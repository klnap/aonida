/** Optional external byte-transfer endpoint. Omitting it keeps Native Upload as the default. */
export interface UploadTransport {
  readonly id: string
  /** Fixed HTTPS endpoint for the trusted transport deployment; never supplied by a browser request. */
  readonly endpoint: string
  /** Storage adapters this transport is configured to reach. */
  readonly storage: string
  /** Provider upload protocol spoken by this transfer endpoint. */
  readonly protocol: string
  /** HMAC secret shared only with the configured Worker deployment. Keep server-side. */
  readonly secret: string
  /** Additional conservative transfer cap, bounded by the upload collection's own limit. */
  readonly maxSizeBytes?: number
}

/** Short-lived bearer capability issued only after the application authorizes an upload. */
export interface UploadTransfer {
  readonly model: string
  readonly id: string
  readonly ticket: string
  readonly endpoint: string
  readonly filename: string
  readonly contentType: string
  readonly size: number
  readonly expiresAt: string
  readonly protocolVersion: number
}

/** Metadata the transport may use for the provider request, read from the persisted upload intent. */
export interface UploadIntentAuthorization {
  readonly model: string
  readonly id: string
  readonly storage: string
  readonly filename: string
  readonly contentType: string
  readonly size: number
  readonly expiresAt: string
}
