# A shared rental calendar

## Use Cases

- A dispatcher reserves a camera kit for an order without receiving general edit permissions. Another dispatcher may book the same kit starting on the return date.
- A rental desk retries a lost response using the same idempotency key. A second order that overlaps a confirmed interval must choose different dates.

## Example Usage

Copy `index.ts` into an external ESM package. Compile it with TypeScript declarations and export the emitted `index.js`. Declare matching `aonida` and `zod` peers. Install the archive in the host, then register both exports. This example uses the host's application history. Generate, review and apply the host migration before accepting requests.

```ts
import { Config } from 'aonida'
import { fleet, rentals } from 'example-rentals'

export default Config({
  database: { url: process.env.DATABASE_URL! },
  encryption: { key: process.env.AONIDA_ENCRYPTION_KEY! },
  delivery: { outbox: { source: 'https://rentals.example/', targets: [] } },
  modules: [fleet, rentals],
})
```

With a verified actor and existing unit and order IDs, execute the registered operation. Keep the same key and payload across retries of that intent.

```ts
import { api } from 'aonida'
import { reserve } from 'example-rentals'

const confirmation = await api.execute(reserve, {
  unitId, orderId, expectedVersion: 1, start: '2027-06-10', end: '2027-06-13',
}, { actor, idempotencyKey })
```

The employee needs `rentals:reserve`, `fleet:hold`, `documents:read`, `model.rentalunit:read`, `field.rentalunit.calendar:read`, `model.rentalorder:read` and `field.rentalorder.state:read`. Calendar readers can see all booked dates and order IDs on a visible unit. Scope record access accordingly. The internal fleet operation has no Management route. Keep its API inside trusted business code. The public route is `POST /api/admin/management/v1/operations/rentals.reserve`.

The order update, nested fleet operation, history, durable event and job share a transaction. The end date is exclusive. Concurrent reservations version the same unit row. On contention, reread and reconcile before another decision. The calendar is a small illustrative aggregate. Limit its size in a real application and design cancellation, deletion, retention and resource access rules for that domain.

Ordinary requests run with PostgreSQL alone. Process pending jobs and durable deliveries with the standard workers or bounded scheduled calls. Keep downstream actions idempotent. See [business operations](../../docs/aonida/business-operations.md).

To exercise the example in a disposable host, place `verify.mjs` next to the emitted module or replace its local import with the installed package name. Call `await verifyAllocation(app, ownerRequest, employeeRequest)` with two different authenticated sessions. It creates fixtures and checks contention, replay, rollback of the losing order and adjacent bookings.
