export type NotificationChannel = 'inApp' | 'email' | import('./channel-types.js').ExtensionChannel

/** A stable resource identity. Presentation and authorization are resolved when the inbox is read. */
export interface NotificationResource {
  readonly kind: string
  readonly model?: string
  readonly id?: string
  readonly locale?: string
  readonly stage?: 'draft' | 'published'
  readonly threadId?: string
  readonly commentId?: string
  readonly anchor?: import("../comments/types.js").CommentAnchor
}

/** Serializable, non-sensitive event data. Definitions own runtime validation and presentation keys. */
export interface NotificationDefinition<T = Readonly<Record<string, unknown>>> {
  readonly name: string
  readonly category: string
  readonly channels: readonly NotificationChannel[]
  readonly optional?: boolean
  readonly validate: (value: unknown) => value is T
  /** Stable translation key in the registering module's dashboard catalog. */
  readonly messageKey: string
  /** Optional React Email presentation. The channel is not exposed until durable delivery is composed. */
  readonly email?: NotificationEmailTemplate<T> | import('./localized-email.js').LocalizedEmail<T>
}

/** Email content is rendered by the registered notification job and delivered through app.email. */
export interface NotificationEmailTemplate<T = Readonly<Record<string, unknown>>> {
  readonly subject: (input: { readonly data: T; readonly resource: NotificationResource | null; readonly locale?: string }) => string
  readonly render: (input: { readonly data: T; readonly resource: NotificationResource | null; readonly locale?: string }) => import('react').ReactElement
}

export interface NotificationEmailJobInput {
  readonly owner?: string
  readonly recipientId: string
  readonly type: string
  readonly data: Readonly<Record<string, unknown>>
  readonly resource: NotificationResource | null
}

export interface NotificationEmailEnqueueInput extends NotificationEmailJobInput {
  readonly idempotencyKey: string
  readonly legacyKey?: string
}

export interface NotificationEmailRecipient {
  readonly locale?: string
  readonly email: string
  /** Rechecked by the worker immediately before sending. */
  readonly emailEnabled: boolean
}

/** Host supplies the trusted active-user resolver; queue insertion is owned here and shares the notification transaction. */
export interface NotificationEmailDelivery {
  enqueue(transaction: import('aonida/database').DatabaseTransaction, input: NotificationEmailEnqueueInput): Promise<void>
}

export interface NotificationRecord {
  readonly id: string
  readonly type: string
  readonly category: string
  readonly data: Readonly<Record<string, unknown>>
  readonly actorId: string | null
  readonly resource: NotificationResource | null
  readonly groupKey: string | null
  readonly createdAt: string
  readonly readAt: string | null
}

export interface NotificationPage {
  readonly items: readonly NotificationRecord[]
  readonly nextCursor: string | null
  readonly unreadCount: number
}

export interface NotificationPreference {
  readonly category: string
  readonly channel: NotificationChannel
  readonly enabled: boolean
}

export interface NotificationSendInput {
  readonly type: string
  readonly recipients: readonly string[]
  readonly data: Readonly<Record<string, unknown>>
  readonly actorId?: string
  readonly resource?: NotificationResource
  /** Stable logical event identity. Scoped to the registering module, type, recipient and channel. Grouping does not affect retries. */
  readonly idempotencyKey: string
  readonly groupKey?: string
}

export interface StoredNotificationInput extends Omit<NotificationSendInput, 'recipients' | 'actorId' | 'resource' | 'groupKey'> {
  readonly recipientId: string
  readonly legacyKey?: string
  readonly category: string
  readonly actorId?: string | null
  readonly resource?: NotificationResource | null
  readonly groupKey?: string | null
}

export interface NotificationTypeInfo {
  readonly name: string
  readonly category: string
  readonly channels: readonly NotificationChannel[]
  readonly optional: boolean
  readonly messageKey: string
}

export interface NotificationQuery {
  readonly recipientId: string
  readonly id?: string
  /** Exact resource identities authorized by the trusted application. Omission is for trusted storage callers. */
  readonly visibleResources?: readonly NotificationResource[]
  readonly category?: string
  readonly type?: string
  readonly unread?: boolean
  readonly cursor?: string
  readonly limit?: number
}

/** Recipient-scoped persistence. Implementations must include recipient identity in every read and mutation predicate. */
export interface NotificationStorage {
  readonly deliveries?: import('./channel-types.js').DeliveryStore
  create(input: StoredNotificationInput): Promise<'created' | 'duplicate' | 'ineligible'>
  list(input: NotificationQuery): Promise<NotificationPage>
  linkedResources(input: {
    readonly recipientId: string
    readonly after?: NotificationResource
    readonly ids?: readonly string[]
    readonly unread?: boolean
    readonly limit: number
  }): Promise<readonly NotificationResource[]>
  setRead(input: { readonly recipientId: string; readonly ids: readonly string[]; readonly read: boolean; readonly visibleResources?: readonly NotificationResource[] }): Promise<number>
  markAllRead(recipientId: string, visibleResources?: readonly NotificationResource[]): Promise<number>
  preferences(recipientId: string): Promise<readonly NotificationPreference[]>
  savePreferences(recipientId: string, preferences: readonly NotificationPreference[]): Promise<void>
  prune(cutoff: string, limit: number): Promise<number>
}
