# SDK, CLI, and MCP

## Content SDK

Install `@aonida/sdk` independently for a frontend or other Content API consumer. Generate schema types in the application project with `bun run aonida types:generate content.generated.ts`, then use them with the SDK:

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

const client = createClient<ContentSchema>({
  url: 'http://127.0.0.1:4321',
  locale: 'en',
})
const articles = await client.find({ model: 'article', select: { title: true } })
const titles = articles.results.map(article => article.title)
```

Copy the generated type file to the frontend or share it through a types package. Replace the example URL with your server origin. Use your own public configuration in a browser. The SDK supplies the query path and runs independently of the server framework and PostgreSQL.

Check the generated field's `nullable` flag even for required fields. A required text field can still have a query result type of `string | null`. Infer the result or handle missing titles explicitly. An offline `locales: []` does not determine the live registry. Check [project configuration](project-configuration.md) and pass a registered code with the SDK’s `locale` option.

Use a client-wide locale only if every query supports it. For mixed projects omit the default and pass `locale` on localized queries. A model with `localization: 'none'` rejects an explicit locale with `INVALID_LOCALE`.

The Local API and SDK share [pagination and automatic iteration](pagination.md). Public selection, filtering and sorting are separate grants. Inspect the generated field metadata after changing a grant. For example, `integer()` is selectable but has no public range filter or sort. For a new catalogue requiring both, the declaration `number({ min: 0, precision: 0, content: { public: true, filter: ['gte', 'lte'], sort: true } })` supports `where: { price: { gte: 600 } }, sort: '-price'` on a public product model. Review numeric storage and validation needs before choosing a field. Changing existing storage requires migration review.

Use `client.single({ model: 'homepage' })` for a single model. Content requests identify their target with `model` and single reads use `operation: 'single'`. Regenerate SDK types and update saved query source using the former collection or singleton keys before reuse. Management MCP exposes `aonida_get_single` and `aonida_save_single`.

## Content API overload

Each Content API instance shares eight active slots across planned queries, public media lookups and redirects. A validated query can wait in arrival order behind those slots for up to 50 ms, with at most eight waiting. Once eight waiting queries have entered, no more can queue until an active slot becomes free without a waiting query to take it. A Composite Query occupies one slot. Media and redirect lookups still fail immediately when full. These limits are fixed per instance. Locale discovery, authentication, request parsing and other application traffic are outside this gate.

An overflowing or expired wait returns HTTP 503 with `QUERY_LIMIT`. The query's five-second execution budget starts before planning and includes admission. An aborted or expired query cannot start a new read after waiting. Database statements and lock acquisition also have their own timeouts. Neither a client disconnect nor the admission timer guarantees that an already running database statement has stopped.

Start with the default five-connection application pool. Account separately for authentication and other workers across all instances. Use bounded client fan-out, coalesce duplicate reads, and back off with jitter within a caller deadline on transient overload. A query validation error needs a corrected request. Check readiness and database connectivity on persistent failures. A 503 is not a request rate quota. Keep deployment rate and body limits in place.

## Localized static routes

The SDK exports `localizedStaticPaths` for Astro `getStaticPaths()`. Pass a typed `client.paginate()` read for each public locale and select the record ID and localized slug. Keep `draft: false` so build output contains published content only.

```ts
import { localizedStaticPaths } from '@aonida/sdk'
import { client } from '../../content/client' // ContentClient<ContentSchema>

export async function getStaticPaths() {
  return localizedStaticPaths({
    model: 'articles',
    locales: ['en', 'fr'],
    read: locale => client.paginate({
      model: 'articles',
      locale,
      draft: false,
      select: { id: true, slug: true },
      sort: 'slug',
      pagination: { mode: 'cursor', limit: 100 },
    }),
    slug: record => record.slug,
  })
}

const { id, locale, slug } = Astro.props
```

The helper sorts routes independently of API page order, skips records without a public slug and rejects duplicate routes within a locale with both record IDs in the diagnostic. The same slug may appear in separate locales. Invalid path segments and encoded traversal are rejected. `getStaticPaths()` can pass the returned `params` and `props` directly to an Astro route such as `src/pages/[locale]/articles/[slug].astro`. See Astro's [static route generation guide](https://docs.astro.build/en/reference/routing-reference/#getstaticpaths).

## Contract inventory and recovery

| Boundary | Authoritative input and successful result | Failure or recovery |
| --- | --- | --- |
| Declarations | `Config`, `Model`, `FieldType` and `Module` feed the compiler. Inspect `app:info --json` for compiled fields, targets, dependencies and capabilities. | Correct unsupported keys in closed declarations. Named storage, custom field properties and domain data retain their own contracts. |
| App and Local API | `api.find` from `aonida` returns authorized `results` and pagination. `create` returns a document. Transaction-bound `ctx.documents` supplies updates and publication. | Inspect the returned version. Refresh on conflict. Never replace the reviewed version automatically. |
| Operations and Events | `run` receives parsed input. The caller receives the returned value or parsed output. Await in-process Event handlers. Durable delivery is asynchronous. | Invalid output rejects before commit. A follow-up failure after commit requires reconciliation. Durable handlers must tolerate duplicate delivery. |
| Jobs and providers | Enqueue returns a durable execution snapshot. An idempotency key may resolve to an existing execution. Email `accepted` records provider acceptance only. Storage lookup can return null. | Read Job status and attempt history. Cancellation may be cooperative. Reconcile provider side effects before replay. |
| Content API and SDK | `find` returns `{ results, pagination }`, including `results: []`. Counts may be zero. `findOne`, `findById`, `single` and redirect lookup may return null. Composite keys correspond to requests. | Inspect `ContentRequestError.category` and `problem`. Invalid response envelopes reject even on HTTP success. The SDK cannot reconstruct erased field validators. Regenerate types after schema changes. |
| Management and Dashboard | Authenticated operations return scoped results. Bulk preview issues a review token. Read each execution record independently. | A batch can contain completed, unchanged, blocked, failed, conflicting or uncertain records. A committed follow-up failure must never requeue the write. Resolve editor conflicts with an explicit choice. |
| Dashboard extensions | Registered routes, views, actions and components consume the authorized Dashboard contracts. | Keep validation beside the affected field. Use the existing shared fallback for unexpected rendering failures. |
| CLI and MCP | Local inspection reads trusted project declarations. Management commands and fixed MCP tools use the authenticated Management API. | Check CLI exit status or MCP `isError` before using the payload. Unknown writes require a fresh authorized read. |

See [application contracts](application.md) and [diagnostic fields and recovery](cli-and-diagnostics.md). Discovery grants no additional permissions.

## CLI

Use the project-local executable with `bun run aonida ...`. Supported commands are shown by `bun run aonida --help`. Migration and type-generation commands use the configured application. Management commands connect to a running application and require their configured authorization.

Management commands with `--json` now write the failure object to stdout, matching the result stream. Read `error.code`, `error.outcome` and optional safe `error.details`. Management exit codes are 0 for success, 1 for rejection, 2 for invalid usage and 3 for transport or server failure. Local inspections have their own diagnostic shape and exit codes. Stdio MCP reserves stdout for protocol messages.

## MCP

Remote MCP is unsupported. An existing `remoteMcp` setting is rejected during configuration validation and prevents application startup. Remove that setting when upgrading. Existing OAuth clients, consents and tokens are retained as historical records, but cannot authorize new work. Use local MCP over stdio with a scoped Management API Secret Key supplied as `AONIDA_API_KEY` in the MCP client's environment and the explicit loopback application URL in `AONIDA_URL`. Keep credentials out of arguments, prompts and logs. See the [MCP setup and credential guidance](agent-experience.md#connect-local-mcp).

The Management API checks current authorization on every call. Tool discovery grants no permissions. Interactive browser sign-in establishes a human session and does not enable remote MCP.
