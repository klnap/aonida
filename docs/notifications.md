# Notifications and Inbox

Notifications are persistent, recipient-owned records. The existing Sonner toast system remains transient operation feedback.

## Register a type

Modules register stable semantic types through the existing `Module` contract:

```ts
import { Module, Notification } from 'aonida'

const mentioned = Notification<Readonly<Record<string, unknown>>>({
  name: 'example.review-requested',
  category: 'editorial.review',
  channels: ['inApp'],
  messageKey: 'modules.example.notifications.reviewRequested',
  validate(value): value is { readonly documentId: string } {
    return typeof value === 'object' && value !== null &&
      !Array.isArray(value) && typeof (value as { documentId?: unknown }).documentId === 'string'
  },
})

export const exampleModule = Module({
  name: 'example',
  notifications: [mentioned],
})
```

Place Dashboard, email and SMS copy in separate `dashboard/i18n/`, `notifications/emails/i18n/` and `notifications/sms/i18n/` locale directories. Each participating channel needs an `en.ts` default export. Keep email and SMS templates on the server; only Dashboard catalogs are browser resources. The legacy `dashboardTranslations` field remains available while existing modules migrate.

The framework validates type and category identities, supported channels, data size and shape, resource identity and recipient IDs. Store only semantic arguments and stable resource references; do not copy document or comment text into notification data. Types that offer only in-app delivery work without an email configuration.

## Send from trusted server code

```ts
await app.notifications.send({
  type: 'example.review-requested',
  recipients: ['user:account-id'],
  data: { documentId },
  resource: { kind: 'document', model: 'articles', id: documentId, stage: 'draft' },
  actorId: 'user:actor-id',
  idempotencyKey: `review-requested:${requestId}`,
})
```

This is an in-process server API, not an HTTP send endpoint. Recipients use trusted IAM user identities. PostgreSQL stores the underlying account ID and references the native IAM user. A send made inside an existing `DatabaseTransaction` can pass `{ transaction }` as the second argument; comment mutations do so, making comment and notification creation atomic. A repeated recipient and idempotency key is ignored.

## Inbox and preferences

The Dashboard bell shows the unread count and recent records. The Inbox provides category and unread filters, cursor pagination, read-state controls and contextual links. The Account page contains notification preferences. The server checks the current recipient, model, stage and locale grants before exposing document-linked entries. Comment notifications additionally verify the stored comment destination, its anchor field and the configured discussion policy. The Dashboard revalidates the notification when opening its destination, which enforces its own access rules. Notification previews use generic type messages.

PostgreSQL pages use `(created_at, id)` keyset cursors and recipient/category indexes. The page, unread count and read-state mutations apply the same authorized resource set before selecting or changing rows. The server resolves distinct resource identities in bounded batches. Inactive recipients lose inbox access while their native identity and history are retained. The storage API exposes a bounded prune operation with a default 90-day retention period; a scheduled caller should invoke it in batches.

## Local PostgreSQL acceptance

The adapter suite uses isolated databases in the labeled Playground PostgreSQL container. A sequential benchmark run measured one recipient at growing history sizes of 100, 1,000, and 10,000 rows. In the latest run, at 10,000 rows fetching all 200 pages of 50 took 610 ms; count plus the first page took 4.4 ms; category-filtered first-page retrieval took 3.6 ms. Marking 1,000 unread rows took 48 ms. Creating 100 records took 239 ms, ten concurrent requests for one idempotency key took 23 ms and created one record, and deleting 100 expired records in batches of 25 took 16 ms. These are one-run local measurements, not service-level limits.

`EXPLAIN (ANALYZE, BUFFERS)` for the 10,000-row category page selected `ix_cms_notifications_recipient_category_page` with an index-only scan and measured 0.164 ms execution time. The 10,000-row history stays paginated in 50-row API responses. In the authenticated headless browser journey, a 20-row Inbox response was 10.4 KB; count responses were 668 bytes; the first visible row appeared 0.96 seconds after Inbox navigation began; and one unread-count request occurred during a 31-second observation window, consistent with the 30-second refresh interval. The render timing includes route and request startup, so it is a workflow measurement rather than an isolated React render benchmark. Inbox pagination retains and renders one 20-record page at a time; the browser traversed all 45 fixture records and returned to the prior page.

The focused PostgreSQL route fixture verifies recipient isolation, record and locale restrictions, permission changes to comment fields, effective team membership changes, cursor precision and authorized read-state updates.

## Current delivery boundary

In-app creation remains independent of optional email delivery. When the shared email provider is configured for delivery and PostgreSQL Jobs is available, mention and reply notifications are enqueued transactionally with the notification record. The delivery job resolves the current recipient through IAM, rechecks account status and email preference immediately before sending, and retries provider failures through Jobs. Email is only advertised as a supported channel when that delivery path is composed. React Email templates are used for notification messages. Controlled Mailpit verification exercised actual SMTP delivery and preference suppression after enqueue. Without delivery readiness, in-app notifications continue to work and email is not advertised; queued work is never synchronously substituted or discarded. Delivery is at-least-once across the provider-acceptance/job-completion crash window. The bounded `notifications.prune()` operation remains available to a trusted caller; no automatic retention schedule is registered. The existing transactional HTTP Outbox remains unchanged.

## Notifications and email integration evidence

[Project Epic #425](https://github.com/klnap/aonida/issues/425) covers #172–178 and #307–308. The integrated revision `3e048f64948bae9902cae3e922931c8ef87dd7b8` includes recipient and occurrence handling (#220, #226, #236), channel routing (#253), localized messages and transports (#249, #252), layout and package overrides (#255, #256), local previews (#258) and hosted test selection (#330).

[Main quality run 52623888335](https://github.com/klnap/aonida/actions/runs/52623888335) passed all eleven jobs. The disposable PostgreSQL fixtures verified current recipient grants, preference changes between enqueue and delivery, atomic claims and retry isolation. Auth and queued mentions reached the controlled Mailpit inbox. The three offline preview tests passed without SMTP. The override and delivery suites passed six tests each.

The unit job skipped the optional multipart SMTP case. On `6825d91776d8aab7091b09ca3dbf45d59d4becd3`, all five tests in `packages/modules/notifications/localized-email.test.mjs` passed against a fresh loopback Mailpit 1.27.4 instance. Both HTML and plain text contained the synthetic order number and action. The fixture used no external delivery account or relay. These checks cover local delivery and retries. They do not establish exactly-once delivery after a provider accepts a message.
