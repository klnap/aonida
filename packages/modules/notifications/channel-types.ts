import type { NotificationResource } from './types.js'

export type ExtensionChannel = 'sms' | `${string}:${string}`
export type TransportChannel = 'email' | ExtensionChannel
export type DeliveryState = 'skipped' | 'accepted' | 'delivered' | 'retryable' | 'terminal' | 'unknown'

export interface DeliveryIdentity {
  /** Stable, opaque occurrence and recipient digest. */
  readonly deliveryId: string
  readonly channel: TransportChannel
}
export interface DeliveryAttempt extends DeliveryIdentity {
  readonly attemptId: string
}
export interface DeliveryStatus extends DeliveryAttempt {
  readonly state: DeliveryState
  readonly attempts: number
}

export interface DeliveryStore {
  /** Insert unknown before calling transport. Only a proven retryable failure permits another claim. */
  claim(input: DeliveryAttempt & { readonly skipped: boolean }): Promise<boolean>
  settle(input: DeliveryAttempt & { readonly state: Exclude<DeliveryState, 'skipped' | 'delivered'> }): Promise<void>
  /** Called by trusted adapters after authenticating the provider receipt. */
  confirm(input: DeliveryAttempt): Promise<boolean>
  status(input: DeliveryIdentity): Promise<DeliveryStatus | null>
}

export interface ChannelDefinition {
  readonly id: ExtensionChannel
  /** Resolve the current verified destination on the server. Never include it in job input. */
  readonly resolve: (recipientId: string) => Promise<{ readonly destination: string; readonly verified: boolean } | null>
  readonly validate: (destination: string) => boolean
  readonly send: (input: DeliveryAttempt & {
    readonly destination: string
    readonly type: string
    readonly data: Readonly<Record<string, unknown>>
    readonly resource: NotificationResource | null
    readonly signal: AbortSignal
  }) => Promise<'accepted' | 'retryable' | 'terminal' | 'unknown'>
}

export function isNotificationTransport(value: unknown): value is 'inApp' | TransportChannel {
  return value === 'inApp' || value === 'email' || value === 'sms' ||
    (typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}:[a-z][a-z0-9-]{0,62}$/.test(value))
}
