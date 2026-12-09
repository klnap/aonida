export type NotificationChannel = 'inApp' | 'email'

/** A stable resource identity. Presentation and authorization are resolved when the inbox is read. */
export interface NotificationResource {
  readonly kind: string
  readonly model?: string
  readonly id?: string
  readonly locale?: string
  readonly stage?: 'draft' | 'published'
  readonly threadId?: string
  readonly commentId?: string
  readonly anchor?: import('../comments/types.js').CommentAnchor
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
  /** Stable logical event identity. Retries with the same recipient and key are idempotent. */
  readonly idempotencyKey: string
  readonly groupKey?: string
}

export interface StoredNotificationInput extends Omit<NotificationSendInput, 'recipients' | 'actorId' | 'resource' | 'groupKey'> {
  readonly recipientId: string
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
