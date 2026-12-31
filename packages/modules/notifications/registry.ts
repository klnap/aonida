import { nativeNotificationTypes } from './builtins.js'
import { emailOverrides, type Contribution } from './overrides.js'
import { isNotificationTransport } from './channel-types.js'
import type { ChannelDefinition, DeliveryIdentity, DeliveryAttempt, DeliveryStatus, ExtensionChannel } from './channel-types.js'
import { enqueueChannel } from './channel-delivery.js'
import { OperationError } from "aonida/errors"
import type { DatabaseTransaction } from "aonida/database"
import type { NotificationStorage } from './types.js'
import type { NotificationDefinition, NotificationSendInput, NotificationResource, StoredNotificationInput, NotificationTypeInfo, NotificationEmailDelivery } from './types.js'

const namePattern = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){1,5}$/
const categoryPattern = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){0,4}$/
const jsonValue = (value: unknown, depth = 0): value is null | boolean | number | string | readonly unknown[] | Record<string, unknown> => {
  if (depth > 8) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 2000 && !value.includes('\0')
  if (Array.isArray(value)) return value.length <= 100 && value.every(item => jsonValue(item, depth + 1))
  if (typeof value === 'object') return Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length <= 64 && Object.entries(value).every(([key, item]) => key.length <= 100 && jsonValue(item, depth + 1))
  return false
}

function safeResource(resource: NotificationResource | undefined): NotificationResource | null {
  if (!resource) return null
  if (typeof resource !== 'object' || Object.getPrototypeOf(resource) !== Object.prototype) throw new OperationError('INVALID_OPERATION', 'Notification resource identity is invalid.')
  const keys = Object.keys(resource)
  const allowed = ['kind', 'model', 'id', 'locale', 'stage', 'threadId', 'commentId', 'anchor']
  const anchor = resource.anchor
  const validAnchor = anchor === undefined || typeof anchor === 'object' && anchor !== null && Object.getPrototypeOf(anchor) === Object.prototype &&
    (anchor.scope === 'document' ? Object.keys(anchor).length === 1 :
      (anchor.scope === 'shared' || anchor.scope === 'localized') &&
      Object.keys(anchor).every(key => ['scope', 'path', 'locale'].includes(key)) && Array.isArray(anchor.path) &&
      anchor.path.length > 0 && anchor.path.length <= 32 && anchor.path.every(part => typeof part === 'string' && part.length > 0 && part.length <= 160) &&
      (anchor.scope === 'shared' ? !('locale' in anchor) : 'locale' in anchor && typeof anchor.locale === 'string' && /^[A-Za-z0-9-]{2,64}$/.test(anchor.locale)))
  if (keys.some(key => !allowed.includes(key)) || !/^[a-z][a-zA-Z0-9.-]{0,80}$/.test(resource.kind) ||
      (resource.model !== undefined && (resource.model.length > 63 || !/^(?:[a-z][a-zA-Z0-9]*|[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)+)$/.test(resource.model))) ||
      (resource.id !== undefined && !/^[A-Za-z0-9_-]{1,100}$/.test(resource.id)) ||
      (resource.locale !== undefined && !/^[A-Za-z0-9-]{2,64}$/.test(resource.locale)) ||
      (resource.stage !== undefined && resource.stage !== 'draft' && resource.stage !== 'published') ||
      (resource.threadId !== undefined && !/^[0-9a-f-]{36}$/i.test(resource.threadId)) ||
      (resource.commentId !== undefined && !/^[0-9a-f-]{36}$/i.test(resource.commentId)) || !validAnchor) {
    throw new OperationError('INVALID_OPERATION', 'Notification resource identity is invalid.')
  }
  return { ...resource }
}

type RegisteredNotification = NotificationDefinition & { readonly owner?: string }

export class NotificationRegistry {
  readonly #definitions = new Map<string, RegisteredNotification>()

  readonly #channels = new Map<string, ChannelDefinition>()

  readonly email: ReturnType<typeof emailOverrides>

  constructor(definitions: readonly RegisteredNotification[] = [],
    extensions: readonly { readonly owner: string; readonly channel: ChannelDefinition }[] = [],
    overrides: readonly Contribution[] = []) {
    const owners = new Map<string, string>()
    for (const { owner, channel } of extensions) {
      const id = channel?.id
      if (typeof id !== 'string' || (id !== 'sms' && (!isNotificationTransport(id) || !id.startsWith(owner + ':'))) ||
          typeof channel.resolve !== 'function' || typeof channel.validate !== 'function' || typeof channel.send !== 'function')
        throw new OperationError('INVALID_CONFIG', `Invalid notification channel "${id}" from "${owner}".`)
      if (owners.has(id)) throw new OperationError('INVALID_CONFIG', `Duplicate notification channel "${id}" from "${owners.get(id)}" and "${owner}".`)
      owners.set(id, owner)
      this.#channels.set(id, Object.freeze({ id, resolve: channel.resolve.bind(channel), validate: channel.validate.bind(channel), send: channel.send.bind(channel) }))
    }
    for (const definition of definitions) {
      if (definition.name.length > 120 || !namePattern.test(definition.name) || !categoryPattern.test(definition.category) || this.#definitions.has(definition.name) ||
          !definition.channels.length || new Set(definition.channels).size !== definition.channels.length ||
          !/^([a-z][a-z0-9_-]*\.)+[a-z][a-zA-Z0-9_-]*$/.test(definition.messageKey) || typeof definition.validate !== 'function' ||
          definition.channels.includes('email') && (!definition.email || ('present' in definition.email
            ? typeof definition.email.present !== 'function' || definition.email.owner !== (definition.owner ? 'module:' + definition.owner : 'application')
            : typeof definition.email.subject !== 'function' || typeof definition.email.render !== 'function'))) {
        throw new OperationError('INVALID_CONFIG', `Invalid or duplicate notification definition "${definition.name}".`)
      }
      for (const id of definition.channels) {
        if (id !== 'inApp' && id !== 'email' && !this.#channels.has(id))
          throw new OperationError('INVALID_CONFIG', `Notification "${definition.name}" from "${definition.owner ?? 'application'}" requires unregistered channel "${id}".`)
      }
      this.#definitions.set(definition.name, Object.freeze({ ...definition, channels: [...definition.channels] }))
    }
    this.email = emailOverrides(this.#definitions, overrides)
  }

  channel(id: string) { return this.#channels.get(id) }
  get hasExtensions() { return this.#channels.size > 0 }
  get(name: string): RegisteredNotification | undefined { return this.#definitions.get(name) }
  queued(type: string, owner: string | undefined) {
    const current = this.#definitions.get(type)
    if (!current || current.owner === owner) return current
    // Older jobs lack ownership evidence. Only the reserved native module can prove its original identity.
    if (owner === undefined && current.owner === 'inboxNotifications' &&
        nativeNotificationTypes.some(item => item.name === type && item.validate === current.validate)) return current
    return undefined
  }
  all(): readonly NotificationDefinition[] { return [...this.#definitions.values()] }
  categories(emailDeliveryConfigured = false): readonly string[] { return [...new Set(this.describe(emailDeliveryConfigured).map(item => item.category))].sort() }
  describe(emailDeliveryConfigured = false): readonly NotificationTypeInfo[] { return this.all().flatMap(({ name, category, channels, optional, messageKey, email }) => {
    const available = channels.filter(channel => this.#channels.has(channel) || channel === 'inApp' || channel === 'email' && emailDeliveryConfigured && email !== undefined)
    return available.length ? [{ name, category, channels: available, optional: optional !== false, messageKey }] : []
  }) }

  validate(input: NotificationSendInput): { definition: RegisteredNotification; recipients: readonly string[]; resource: NotificationResource | null } {
    if (!input || typeof input !== 'object') throw new OperationError('INVALID_OPERATION', 'Notification input is invalid.')
    const definition = this.#definitions.get(input.type)
    if (!definition) throw new OperationError('INVALID_OPERATION', `Notification type "${input.type}" is not registered.`)
    if (!Array.isArray(input.recipients) || input.recipients.length === 0 || input.recipients.length > 100 ||
        input.recipients.some(id => typeof id !== 'string' || !/^user:[A-Za-z0-9_-]{1,128}$/.test(id))) {
      throw new OperationError('INVALID_OPERATION', 'Notifications require one or more eligible user recipients.')
    }
    if (typeof input.idempotencyKey !== 'string' || !input.idempotencyKey || input.idempotencyKey.length > 200 || input.idempotencyKey.includes('\0')) {
      throw new OperationError('INVALID_OPERATION', 'Notification idempotency key is invalid.')
    }
    if (!input.data || Object.getPrototypeOf(input.data) !== Object.prototype || !jsonValue(input.data) || JSON.stringify(input.data).length > 8192 || !definition.validate(input.data)) {
      throw new OperationError('INVALID_OPERATION', `Notification data for "${input.type}" is invalid.`)
    }
    if (input.actorId !== undefined && (typeof input.actorId !== 'string' || input.actorId.length > 160 || input.actorId.includes('\0')) ||
        input.groupKey !== undefined && (typeof input.groupKey !== 'string' || input.groupKey.length > 200 || input.groupKey.includes('\0'))) {
      throw new OperationError('INVALID_OPERATION', 'Notification actor or grouping identity is invalid.')
    }
    return { definition, recipients: [...new Set(input.recipients)], resource: safeResource(input.resource) }
  }
}

export interface NotificationAPI {
  delivery(input: DeliveryIdentity): Promise<DeliveryStatus | null>
  confirm(input: DeliveryAttempt): Promise<boolean>
  readonly types: readonly NotificationTypeInfo[]
  readonly categories: readonly string[]
  send(input: NotificationSendInput, options?: { readonly transaction?: DatabaseTransaction }): Promise<{ readonly created: number; readonly duplicates: number; readonly skipped: number }>
  prune(options?: { readonly retentionDays?: number; readonly batchSize?: number }): Promise<number>
}

export function createNotificationAPI(registry: NotificationRegistry, storage: NotificationStorage | undefined,
  transaction?: <T>(callback: (transaction: DatabaseTransaction) => Promise<T>) => Promise<T>,
  emailDelivery?: NotificationEmailDelivery): NotificationAPI {
  return {
    async delivery(input) { return storage?.deliveries?.status(input) ?? null },
    async confirm(input) { return storage?.deliveries?.confirm(input) ?? false },
    types: registry.describe(emailDelivery !== undefined),
    categories: registry.categories(emailDelivery !== undefined),
    async send(input, options) {
      const { definition, recipients, resource } = registry.validate(input)
      // The registry supplies the owner. A caller cannot select a different module through its payload.
      const occurrence = JSON.stringify([definition.owner, definition.name, input.idempotencyKey])
      const write = async (target: NotificationStorage, tx?: DatabaseTransaction) => {
        const storageId = (id: string) => id.slice('user:'.length)
        let created = 0
        let duplicates = 0
        let skipped = 0
        for (const recipientId of [...recipients].sort()) {
          const userId = storageId(recipientId)
          const recipientPreferences = new Map((await target.preferences(userId)).map(item => [`${item.category}:${item.channel}`, item.enabled]))
          const inApp = definition.channels.includes('inApp') && recipientPreferences.get(`${definition.category}:inApp`) !== false
          const email = Boolean(emailDelivery && definition.email && definition.channels.includes('email') && recipientPreferences.get(`${definition.category}:email`) === true)
          const extensions = definition.channels.filter((channel): channel is ExtensionChannel =>
            registry.channel(channel) !== undefined && recipientPreferences.get(`${definition.category}:${channel}`) === true)
          if (!inApp && !email && !extensions.length) { skipped++; continue }
          let outcome: 'created' | 'duplicate' | 'ineligible' | undefined
          if (inApp) {
            const record: StoredNotificationInput = {
              type: input.type, category: definition.category, recipientId: userId, data: input.data,
              actorId: input.actorId ?? null, resource, groupKey: input.groupKey ?? null,
              idempotencyKey: occurrence, legacyKey: input.idempotencyKey,
            }
            outcome = await target.create(record)
          }
          if (outcome === 'ineligible') { skipped++; continue }
          if (outcome === 'duplicate') { duplicates++; continue }
          if (outcome === 'created') created++
          for (const channel of extensions) {
            if (!tx?.jobs || !target.deliveries) throw new OperationError('QUEUE_NOT_CONFIGURED', 'Channel delivery requires durable notification and job storage.')
            await enqueueChannel(tx.jobs, { ...(definition.owner && { owner: definition.owner }), recipientId: userId, type: input.type, data: input.data, resource }, occurrence, channel)
          }
          if (email) {
            if (!tx?.jobs) throw new OperationError('QUEUE_NOT_CONFIGURED', 'Notification email requires configured durable job storage.')
            await emailDelivery!.enqueue(tx, {
              ...(definition.owner && { owner: definition.owner }),
              recipientId: userId, type: input.type, data: input.data, resource,
              idempotencyKey: `${occurrence}:email`, legacyKey: `${input.idempotencyKey}:email`,
            })
          }
        }
        return { created, duplicates, skipped }
      }
      if (options?.transaction) {
        if (!options.transaction.notifications) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support notifications.')
        return write(options.transaction.notifications, options.transaction)
      }
      if (!storage) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support notifications.')
      if (transaction) return transaction(async tx => {
        if (!tx.notifications) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support notifications.')
        return write(tx.notifications, tx)
      })
      return write(storage)
    },
    async prune(options) {
      if (!storage) return 0
      const retentionDays = Math.min(365, Math.max(30, Math.trunc(options?.retentionDays ?? 90)))
      return storage.prune(new Date(Date.now() - retentionDays * 86400_000).toISOString(), Math.min(5000, Math.max(1, options?.batchSize ?? 1000)))
    },
  }
}
