# Orders consumer

Copy this directory into an empty project alongside the starter's `package.json`, `tsconfig.json` and `migrations/`. Merge the example's `migrations/owners/orders` into that directory. The reviewed Orders migration belongs to the Module. Use the packed framework as the project's `aonida` dependency. Include the Dashboard TSX files in TypeScript with `jsx: "react-jsx"` and install the matching React 19 types. Use a fresh PostgreSQL database and the starter's normal setup credentials.

```sh
bun install
bun run aonida migrate
bun run aonida migration:status --json
bun run build
bun dev
```

Create a pending order with a unique number. Open the order in the draft editor to see activity. The widget uses the signed-in Dashboard client and reads only activities linked to that document. It has no server credentials.

The application calls its Operation on the server after authenticating the request.

```ts
import { createApp } from 'aonida'
import config from './app.config.js'
import { shipOrder } from './operations/ship-order.operation.js'

const app = await createApp(config)
export async function ship(request: Request, id: string) {
  const identity = await app.auth.authenticate(request)
  if (identity.status !== 'ok') throw new Error('Sign in to ship an order.')
  return app.api.execute(shipOrder, { id }, { actor: identity.actor })
}
```

Close the App on server shutdown. Run `bun run aonida outbox:process` for pending deliveries. The durable subscription logs the shipment. The application has no external webhook targets.

Grant the reader `documents:read`, model read and both field reads on Order. A shipper additionally needs `orders:ship`, `documents:write`, Order update, state write, Order Activity read and create, and read and write on both activity fields. Permission registration alone grants nothing. These grants allow direct edits too. The atomic state change and activity append are guarantees of the Operation.

## Maintainer verification

Use an isolated installed copy outside the checkout with the starter and Orders migration histories. From the framework workspace run `bun packages/aonida/scripts/verify-orders.ts /absolute/path/to/consumer` with `AONIDA_TEST_POSTGRES_ADMIN_URL` pointing to disposable loopback PostgreSQL. Provide `AONIDA_DASHBOARD_PLAYWRIGHT_MODULE` and `AONIDA_DASHBOARD_CHROMIUM` for browser checks. The harness checks the installed CLI and migration status, builds a temporary copy with a local invitation email sink, provisions users through HTTP, exercises the installed package and removes its test database and temporary application folder. It deliberately omits activity message write from one role to force failure after the order update.
