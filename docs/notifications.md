# Notifications and Inbox

Notifications are persistent, recipient-owned records. The existing Sonner toast system remains transient operation feedback.

## Register a type

Modules register stable semantic types through the existing `Module` contract:

```ts
import { defineNotification } from 'aonida'

const mentioned = defineNotification({
  name: 'example.review-requested',
  category: 'editorial.review',
  channels: ['inApp'],
  messageKey: 'modules.example.notifications.reviewRequested',
  validate(value): value is { readonly documentId: string } {
    return typeof value === 'object' && value !== null &&
      !Array.isArray(value) && typeof (value as { documentId?: unknown }).documentId === 'string'
  },
})

export const exampleModule = {
  id: 'example',
  notifications: [mentioned],
  dashboardTranslations: {
    en: { notifications: { reviewRequested: 'A review was requested.' } },
  },
}
```

The framework validates type and category identities, supported channels, data size and shape, resource identity and recipient IDs. Store only semantic arguments and stable resource references; do not copy document or comment text into notification data. Types that offer only in-app delivery work without an email configuration.

## Send from trusted server code

```ts
await cms.notifications.send({
  type: 'example.review-requested',
  recipients: ['user:better-auth-user-id'],
  data: { documentId },
  resource: { kind: 'document', model: 'articles', id: documentId, stage: 'draft' },
  actorId: 'user:actor-id',
  idempotencyKey: `review-requested:${requestId}`,
})
```

This is an in-process server API, not an HTTP send endpoint. Recipients use trusted IAM user identities. PostgreSQL stores the underlying Better Auth user ID and references the native IAM user. A send made inside an existing `DatabaseTransaction` can pass `{ transaction }` as the second argument; comment mutations do so, making comment and notification creation atomic. A repeated recipient and idempotency key is ignored.

## Inbox and preferences

The Dashboard bell shows the unread count and recent records. The Inbox provides category and unread filters, cursor pagination, read-state controls and contextual links. The Account page contains notification preferences. The server checks the current recipient, model, stage and locale grants before exposing document-linked entries. Comment notifications additionally verify the stored comment destination, its anchor field and the configured discussion policy. The Dashboard revalidates the notification when opening its destination, which enforces its own access rules. Notification previews use generic type messages.

PostgreSQL pages use `(created_at, id)` keyset cursors and recipient/category indexes. The page, unread count and read-state mutations apply the same authorized resource set before selecting or changing rows. The server resolves distinct resource identities in bounded batches. Inactive recipients lose inbox access while their native identity and history are retained. The storage API exposes a bounded prune operation with a default 90-day retention period; a scheduled caller should invoke it in batches.

## Local PostgreSQL acceptance

The adapter suite uses isolated databases in the labeled Playground PostgreSQL container. A sequential benchmark run measured one recipient at growing history sizes of 100, 1,000, and 10,000 rows. In the latest run, at 10,000 rows fetching all 200 pages of 50 took 610 ms; count plus the first page took 4.4 ms; category-filtered first-page retrieval took 3.6 ms. Marking 1,000 unread rows took 48 ms. Creating 100 records took 239 ms, ten concurrent requests for one idempotency key took 23 ms and created one record, and deleting 100 expired records in batches of 25 took 16 ms. These are one-run local measurements, not service-level limits.

`EXPLAIN (ANALYZE, BUFFERS)` for the 10,000-row category page selected `ix_cms_notifications_recipient_category_page` with an index-only scan and measured 0.164 ms execution time. The 10,000-row history stays paginated in 50-row API responses. In the authenticated headless browser journey, a 20-row Inbox response was 10.4 KB; count responses were 668 bytes; the first visible row appeared 0.96 seconds after Inbox navigation began; and one unread-count request occurred during a 31-second observation window, consistent with the 30-second refresh interval. The render timing includes route and request startup, so it is a workflow measurement rather than an isolated React render benchmark. Inbox pagination retains and renders one 20-record page at a time; the browser traversed all 45 fixture records and returned to the prior page.

The focused PostgreSQL route fixture verifies recipient isolation, record and locale restrictions, permission changes to comment fields, effective team membership changes, cursor precision and authorized read-state updates.

## Current delivery boundary

In-app creation remains independent of optional email delivery. Runtime provides provider-neutral email delivery and the SMTP adapter implements that contract. The authentication module owns its React Email templates and localized transactional messages. Mailpit verification covers generic delivery and authentication messages, not notification email. Notification email remains unavailable: the notification registry advertises only in-app channels until IAM provides a stable eligible-user/contact and per-category channel-preference contract plus notification-specific localized rendering. Native Jobs is integrated through its public API, including transaction-scoped enqueue and PostgreSQL execution; no notification-email job or automatic retention schedule is registered yet. The bounded `notifications.prune()` operation remains available to a trusted caller. External provider acceptance does not guarantee inbox delivery. The existing transactional HTTP outbox remains unchanged.
