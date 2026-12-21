# Orders consumer

Copy the example into a new project with the matching starter package manifest, TypeScript configuration and application migration history. Merge `migrations/owners/orders` into the starter's migrations directory. The active Orders migration targets shared PostgreSQL storage and retains independent ownership. The file in `legacy/` preserves the old namespaced history for comparison. Never replace applied migrations. Existing installations must review their [migration path](../../docs/aonida/migrations.md) first.

Install a matching packed framework and React 19 types. Include the Dashboard TSX files with `jsx: "react-jsx"`. Use a fresh PostgreSQL database, the normal setup credentials and a separate persistent `AONIDA_ENCRYPTION_KEY` containing 32 random bytes in canonical base64. Keep it server-side and stable across restarts.

```sh
bun install
bun run aonida config:validate --json
bun run aonida migrate
bun run aonida migration:status --json
bun run build
bun dev
```

## Use Cases

- A warehouse employee checks the order and ships it once. Grant `documents:read`, `model.order:read`, `field.order.number:read`, `field.order.state:read`, `orders:ship`, `model.orderactivity:read`, `field.orderactivity.order:read` and `field.orderactivity.message:read`. The two model declarations name the only operation allowed to set shipment state and create populated timeline entries. The role needs no general write, create or update permission.
- A reader opens the same order with only the first four grants. The shipment action is absent and the timeline remains restricted. The server independently checks both capabilities. Revoking the shipper's role also prevents replay.
- A connection drops after commit. Retry from the widget with the same intent and session. The timeline shows a single shipment. For a conflict, review the saved state and version before starting another intent.

## Example Usage

Create an order with a unique number. The default state is pending. Open its working copy in the Dashboard. The widget uses `client.execute<typeof shipOrder>` and imports the operation only as a type. After success, reopen the order to see its current state. The widget leaves unrelated editor input intact.

The same operation can run on the server.

```ts
import { createApp } from 'aonida'
import config from './app.config.js'
import { shipOrder } from './operations/ship-order.operation.js'

const app = await createApp(config)
export async function ship(request: Request, id: string, expectedVersion: number, idempotencyKey: string) {
  const identity = await app.auth.authenticate(request)
  if (identity.status !== 'ok') throw new Error('Sign in to ship an order.')
  return app.api.execute(shipOrder, { id, expectedVersion }, { actor: identity.actor, idempotencyKey })
}
```

Close the App on shutdown. Shipment writes the order, a separate timeline projection and a trusted business activity. It registers a durable event and the dispatch preparation job in the same transaction. The subscription logs synthetic shipment identifiers. The job produces a local reference. No carrier request is made. Use the existing Outbox processor and jobs worker for post-commit processing. See [business operations](../../docs/aonida/business-operations.md) for retry, access and retention rules.

## Maintainer verification

Use an isolated installed copy outside the checkout with the starter and Orders migration histories. From the framework workspace run `bun packages/aonida/scripts/verify-orders.ts /absolute/path/to/consumer` with `AONIDA_TEST_POSTGRES_ADMIN_URL` pointing to disposable loopback PostgreSQL. Provide `AONIDA_DASHBOARD_PLAYWRIGHT_MODULE` and `AONIDA_DASHBOARD_CHROMIUM` for browser checks. The harness verifies a second empty migration diff, exact owner histories, employee grants, role revocation, contention, receipt replay, independent App lifetimes, disabled-module denial and transactional effects. The partial role lacks activity message read access, forcing rollback after the order change.

### Example Usage — dispatch queue

Install the matching React, TanStack Router, TanStack Query and Zod dependencies in the host. For this build the example used React 19.3.1, @tanstack/react-router 1.170.46, @tanstack/react-query 5.108.4 and Zod 4.6.6. Keep these shared when packaging the UI.

Open **Dispatch queue** as the shipper in draft mode. Filter pending orders, choose an order and open **Prepare shipment**. Choose collection or provide a courier reference such as AB-1234, enter the package count and date, and confirm. Do not enter personal information in timeline notes. The form shares its validation schema with the server and loads on navigation. Review the refreshed order and activity. An ambiguous response offers a retry for the same intent while the view remains mounted. After leaving the screen, check the saved order and timeline first.

To distribute the module, replace its application-relative migration path with a URL relative to the compiled module entry, ship the compiled history and export the Dashboard separately. See [independent modules](../../docs/aonida/external-modules.md).
