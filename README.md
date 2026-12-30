# aonida.

The modern headless content framework for editors, developers, and agents.

Made for editors.<br>
Built for developers.<br>
Ready for agents.

The name takes inspiration from the Aonides, a classical poetic name for the Muses associated with Aonia and Mount Helicon.

## License and release status

aonida. is an open-source, self-hosted framework. No commercial service is required. The 0.1.0 early-access release is postponed while the Dashboard is being refined.

The owner-controlled source, including the framework, SDK and creator, is licensed under the [Apache License 2.0](LICENSE). Third-party code, data, fonts, artwork and reference materials retain their own terms and notices. See [password screening](docs/aonida/password-screening.md) for the controls and their limits.

## Create an application

The current distribution can be installed from packed artifacts in a local registry. Public npm installation depends on a published release.

```sh
bun create aonida my-project
cd my-project
cp .env.example .env
```

Set `DATABASE_URL` to a PostgreSQL database URL. Generate independent secrets with `openssl rand -hex 32` and set `AONIDA_AUTH_SECRET` and `AONIDA_SETUP_TOKEN` in `.env`. The setup token grants one-time administrator provisioning authority. Keep the environment file private.

```sh
bun run aonida config:validate
bun run aonida migrate
bun run aonida migration:create initial
# Review any generated migration before applying it.
bun run aonida migrate
bun dev
```

Open the Dashboard at the local address reported by the CLI and complete protected initial administrator setup using the configured setup token. The runtime checks database and authentication readiness and refuses to serve an application with pending migrations. Migration creation and application are explicit operations; production startup never applies migrations automatically.

## Models and configuration

The generated project has one primary configuration, `app.config.ts`:

```ts
import { Config } from 'aonida'
import { env } from './src/env.server.js'
import article from './src/models/article.many.js'
import page from './src/models/page.many.js'

export default Config({
  database: { url: env.DATABASE_URL! },
  models: [article, page],
})
```

The starter already registers `src/models/article.many.ts`. For example, to add Rich Text while retaining the starter’s public fields, update that file as follows. Review the resulting schema migration before applying it.

```ts
import { Model } from 'aonida'
import { text, textarea, richText } from 'aonida/fields'
import { z } from 'zod'

export default Model({
  name: 'article',
  labels: { singular: 'Article', plural: 'Articles' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  schema: {
    title: text({ required: true, validate: z.string().min(3), content: { public: true } }),
    summary: textarea({ required: false, content: { public: true } }),
    body: richText({ required: false }),
  },
})
```

Use `singleton: true` for one logical document across locales. See [models and modules](docs/aonida/models-modules-providers.md) for references, validation and extensions. Existing installations must keep their persisted model names until a reviewed migration preserves their data and references.

## Transactional email

The runtime exposes one provider-independent Email Service. Without an adapter it uses a safe console sink that logs only recipient and subject and reports that it did not deliver the message. Password recovery and email OTP are enabled only when the configured adapter declares delivery capability.

Use the SMTP provider when the project needs mail delivery.

```ts
import { Config } from 'aonida'
import { smtpAdapter } from 'aonida/email/smtp'

export default Config({
  database: { url: process.env.DATABASE_URL! },
  models: [],
  providers: {
    email: smtpAdapter({
      host: process.env.SMTP_HOST!,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === '1',
      requireTLS: process.env.SMTP_REQUIRE_TLS !== '0',
      auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASSWORD! },
      from: { name: 'Example Application', address: process.env.SMTP_FROM! },
    }),
  },
})
```

SMTP credentials stay in server configuration. Port 465 uses implicit TLS by default; other ports require STARTTLS unless `requireTLS: false` is explicitly configured. For local delivery, point the adapter to Mailpit, for example `host: '127.0.0.1', port: 1025, requireTLS: false`, then inspect messages in its web UI. The adapter reports SMTP acceptance, not delivery to a recipient's inbox.

Trusted server-side code and module handlers can send a message with raw HTML/plain text or a React element through `app.email.send({ to, subject, html, text })` or `app.email.send({ to, subject, react: <MyEmail /> })`. React elements are rendered to HTML and plain text on the server before the provider-neutral message reaches an adapter. Messages require a sender (per-message or `providers.email.from`) and at least one body. The API also supports CC, BCC, reply-to, and bounded in-memory attachments. Authentication-owned invitation, email OTP, recovery, and set-password templates use `authentication.email` for branding, localization, and template overrides. Email delivery is direct and synchronous; it does not depend on the job system. Keep email components and `app.email` in server-only modules.

Use `bun run aonida app:info --json` to inspect the compiled schema, module contracts and provider capabilities. Run `bun run aonida config:validate --json` without a database connection and `bun run aonida doctor --json` for readiness. See [return values and recovery](docs/aonida/interfaces.md). Use `bun run aonida migration:create <name>` to generate a reviewed migration, `bun run aonida migrate` to apply it and `bun run aonida migration:status` to inspect migration state. `bun run aonida types:generate [output-file]` generates Content API types from the configured models.

## Dashboard and application extensions

The [Orders example](examples/orders/README.md) combines two models, a transactional Operation, a durable Event and an authorized Dashboard timeline using public imports.

The built-in Dashboard is part of the installed framework. Consumer browser code is registered through `dashboard.entry`; that module exports a typed `DashboardConfig` from `aonida/dashboard`:

```tsx
import type { DashboardConfig, DashboardExtension, DashboardPage } from 'aonida/dashboard'

function EditorialPage() {
  return <h1>Editorial overview</h1>
}

function ReferencePage() {
  return <h1>Editorial reference</h1>
}

const pages = [
  { id: 'editorial', path: '/editorial', label: 'Editorial', component: EditorialPage },
] satisfies readonly DashboardPage[]

const extensions = [{
  id: 'example',
  routes: [{ id: 'reference', label: 'modules.example.navigation.reference', component: ReferencePage }],
}] satisfies readonly DashboardExtension[]

export default { pages, extensions } satisfies DashboardConfig
```

Set `dashboard: { entry: './src/dashboard/index.tsx' }` in `app.config.ts`. Add the server-side module to `modules` with a name matching the extension ID and its interface translations.

```ts
import { Module } from 'aonida'

export const example = Module({
  name: 'example',
  dashboardTranslations: { en: { navigation: { reference: 'Editorial reference' } } },
})
```

Routes and Home widgets belong to the registered server module. Set `extensions[].homeWidgets` to an array of `{ id, label, component }` contributions. Editors can save a personal Home layout, and administrators can set a project default. Widget IDs stay stable across releases.

See [Playground’s Dashboard configuration](apps/playground/dashboard/config.tsx) for registered routes, navigation sections, and a lazy Rich Text extension.

Media and Application Settings are pinned below the editorial navigation. Automatic navigation groups upload models under Media Library. Applications can still place a specific upload model in their custom navigation. The account menu opens personal settings and the sidebar layout editor. Application Settings opens a dedicated navigation context in the same workspace. To place a registered page or extension route there, set `settings: { group: "general" }`. Other groups are `access`, `integrations`, and `system`. Set `settings.order` to position the page within its group.

Model columns can show a thumbnail beside a value or in a dedicated column. Set `thumbnail` to an unconditional root `media()` field to place it beside a scalar column. Add the asset field itself to show it as a separate column.

```ts
dashboard: {
  columns: [
    { field: 'title', thumbnail: 'illustration', width: 'wide' },
    { field: 'illustration', label: 'Illustration', width: 'compact', visible: false },
  ],
}
```

Application storage and translation adapters implement the exported `StorageAdapter` and `TranslationAdapter` contracts. Consumer code exports `Config({...})` from `app.config.ts`, creates one `App` with `createApp(config)`, and uses the `app` passed to trusted operation handlers. Each operation receives an `AppContext` with transaction-bound document services and the framework-verified actor.

In **Settings → Localization**, pick a language preset or enter a custom BCP 47 code. aonida suggests a display name and a local Circle Flag. Administrators can change or clear the flag independently of the content locale. The workspace locale and publication perspective are separate controls.

The local Playground uses the `aonida` database at `127.0.0.1:55432`. To start it from the repository root, run:

```sh
bun run db:up
bun run db:migrate
bun run dashboard
```

Open [Dashboard](http://127.0.0.1:4178/dashboard/). On a trusted single-user machine, the local Playground lets you create the first administrator directly when no setup token is configured. Keep port 4178 private. Production startup disables first-run setup. On an initialized project, `bun run db:seed` adds editorial examples to the same database using local media fixtures and preserves existing records and administrator credentials.

## Commands and production

Generated scripts are `bun dev`, `bun run build` and `bun start`. The framework CLI is available as the project-local `aonida` executable; use `bun run aonida ...` so package managers do not resolve an unrelated global command. Run `bun run aonida --help` for supported commands.

`bun run build` writes the server configuration and Dashboard assets to the Git-ignored `.aonida/build/` directory. Deploy that directory with the project's installed dependencies, application migrations, and environment configuration. Run `bun start` from the project directory. The production process loads the compiled server configuration and serves the built Dashboard over a loopback listener.

**Production login requirement.** The built-in production HTTP server refuses single-factor configuration before opening a listener. The unmodified starter is for development. Configure `authentication.requireEmailCode: true`, a delivering `providers.email` adapter and a server-only `authentication.authorizePasswordRecovery` callback that consumes fresh independent approval for the specific account. Combined mode excludes passwordless email OTP, email-only recovery and Remote MCP. Do not expose the development server as a fallback.

Human browser sessions require fresh sign-in after 60 minutes without server-accepted foreground activity or 24 hours from authentication, whichever comes first. Polling does not renew access. Existing sessions from before this policy require sign-in again. Preserve work before cutover.

Set `NODE_ENV=production` on all production processes including maintenance commands. Run `bun run aonida config:validate --json` with that environment before cutover. Verify delivery, independent mailbox protection, trusted ingress, enrollment and recovery proofing. Stop old writers and revoke old sessions and grants before admitting users. Configuration validation cannot verify those operational controls.

Set `AONIDA_AUTH_SECRET` and `AUTH_BASE_URL` to the production secret and public HTTPS origin. Configure the reverse proxy to terminate TLS and preserve the original `Host` header. The listener defaults to port 4173 and accepts `PORT`. A trusted proxy IP header, if configured, must be set by your reverse proxy after stripping incoming values. Check `/health/ready` and shut down with SIGINT or SIGTERM. In development, Vite reloads browser changes and Bun reloads changed server configuration and model modules. Restart `bun dev` after changing environment variables.

To deliver cache invalidations, configure the source, stable target names, and signed webhook dispatcher in `delivery.outbox`. The HTTP app can run queued deliveries as a lifecycle-owned task. PostgreSQL owns claims and retries. The `bun run aonida outbox:process` command remains available for a standalone batch.

Trusted application modules can register typed background handlers with `Job`. Use `bun run aonida jobs:process [limit]` for one bounded PostgreSQL batch or `bun run aonida jobs:worker` for a persistent worker. Serverless deployments should call `app.processJobs()` from an authenticated provider-triggered endpoint. See [Jobs and scheduling](docs/jobs.md) for retry, recurrence, cancellation, BullMQ integration, and delivery guarantees.

Scheduled publication, unpublication, and publication windows use the existing publication lifecycle and Native Jobs. See [Publication scheduling](docs/publication-scheduling.md) for review binding, transaction behavior, downtime semantics, and current limits.

Multi-document editorial changes use the native Content Releases workspace and reuse each model's publication operations. See [Content releases](docs/content-releases.md) for version binding, atomicity, authorization, scheduling, and supported reference combinations.

The native Content Calendar projects publication schedules, window boundaries and scheduled Content Releases into month, week and agenda views. It does not own scheduling state. See [Content Calendar](docs/content-calendar.md) for range queries, timezone behavior and authorization integration requirements.

Use a scoped Secret Key from **Account → API Keys** in `AONIDA_API_KEY` for Management and local MCP commands. Publishable Keys are public identifiers for Content API clients. The CLI requires an explicit local target through `--url` or `AONIDA_URL`.

```sh
bun run aonida management --help
bun run aonida status --url http://127.0.0.1:4173 --json
bun run aonida mcp --url http://127.0.0.1:4173
```

Remote MCP is unavailable. Remove the `remoteMcp` setting and use local MCP over stdio with a scoped Management API credential. Remote access requires a separately approved authorization design. See the [official Agent Skill](skills/aonida/SKILL.md) for editorial workflows and tool contracts.

## Headless SDK

Frontend applications can install the independent SDK without the server framework:

```sh
bun add @aonida/sdk
```

Generate `content.generated.ts` in the app project with `bun run aonida types:generate content.generated.ts` and make those types available to the frontend.

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

const client = createClient<ContentSchema>({ url: 'http://127.0.0.1:4173', locale: 'en' })
const articles = await client.find({ model: 'article', select: { title: true } })
```

Public reads use the published representation and honor explicit grants on models and fields. Pagination and Content API errors use the same contract in the SDK and the HTTP API. The Content API accepts anonymous reads by default for compatibility; set `contentAPI.anonymous: false` to require an API key. Anonymous access never overrides a supplied invalid key. Publishable Keys (`pk_`) narrow explicitly public model, field, operation, query-capability and locale grants. Secret Keys (`sk_`) are confidential machine actors for Management API operations and authorized integrations. Both are stored as digests in the existing `auth.apikey` table, disclose their full value once, and retain independent expiry, revocation and rotation.

The repository Web example requests the Playground illustration field. Its `content:typegen` script uses a generation-only placeholder ID to compile the media-enabled development schema without accessing the database. Set `DASHBOARD_PUBLIC_MEDIA_IDS` separately to the actual approved local asset IDs when serving the Playground with Media enabled. The script does not change delivery permissions on a running App.

## Package entrypoints

Install `aonida` for the application, native modules, provider adapters, CLI, MCP server, Dashboard, and shared UI. Use the root entrypoint for `createApp`, models, modules, and `Config`; use explicit subpaths for browser-safe or optional integrations:

| Import | Purpose |
| --- | --- |
| `aonida` | Application, models, modules, events, jobs, and server capabilities |
| `aonida/dashboard` | Dashboard extension contracts and browser composition |
| `aonida/ui`, `aonida/icons`, `aonida/dashboard.css` | Shared components, icons, and styles |
| `aonida/testing` | Isolated test application and capability fakes |
| `aonida/storage/local`, `aonida/storage/sanity` | Optional storage adapters |
| `aonida/email/smtp`, `aonida/media/server-processing` | Optional server integrations |
| `aonida/mcp` | MCP integration |
| `@aonida/sdk` | Independently installable consumer SDK |

The framework owns these entrypoints in one installable package; the SDK remains separately installable for headless consumers. Import Dashboard code from the Dashboard/browser entrypoints, and keep application, database, SMTP, and server-processing imports in server modules. For the complete export map, see [`packages/aonida/package.json`](packages/aonida/package.json).

`aonida/testing` provides runner-independent `createTestApp()`, provider fakes, and `createTestDatabase()` for uniquely named PostgreSQL databases with explicit application migrations. Close the app before disposing its test database. See the [application testing guide](docs/aonida/testing.md) for actor-aware operation tests and fake limitations.

## Maintainer workspace

Follow the [engineering verification policy](docs/quality-gates.md) for every change. The lightweight local default is `bun run check:fast`; optionally inspect its plan with `bun run check:fast --plan --json` or provide explicit paths for a focused diagnostic. GitHub Actions is authoritative for required builds, service-backed integration, browser regression, package installation and full repository validation. Continue independent implementation while CI runs. `bun run check:full` is available for explicitly requested full local verification.

The Bun workspace contains framework packages in `packages/`, the reference consumer in `apps/playground/`, the website in `apps/web/`, and the example module in `modules/example/`. The default starter is owned by `packages/create-aonida/starter/`. Main distributed packages are `aonida`, `@aonida/sdk` and the creator `create-aonida`; `aonida` ships the app foundation, API, CLI, MCP, Dashboard, native modules and providers. See [Architecture foundation](docs/architecture/foundation.md), [Notifications and Inbox](docs/notifications.md) and [AGENTS.md](AGENTS.md) for maintainer boundaries and verification guidance.

The frozen Medusa reference and the [historical Playground guide](docs/archive/playground-reference.md) preserve earlier implementation evidence. Graphify runs locally for framework maintainers.

For a fresh workspace run `bun install --frozen-lockfile --ignore-scripts` at the root. Use `bun run build:packages` for staged distributions or `bun run build` when the Playground build is also needed. The project-local Vite+ CLI schedules independent builds through the graph in `vite.config.ts`. SDK builds use `vp pack`. The maintained Dashboard stylesheet build uses Vite+. Installed projects use the framework's Vite-based Dashboard commands and have no `vp` dependency.

Run `bun run check:tooling` for Vite+ formatting and type-aware lint checks on maintained build configuration. This deterministic check uses the local task cache. Builds that replace output trees and stateful commands run without caching. TypeScript still emits declarations and checks the framework's file-level module boundaries. Bun runs existing Bun-specific suites. The Cloudflare provider keeps Vitest with its Workers plugin. Dependency Cruiser, Graphify, and the Next.js website keep their existing responsibilities.

## Dashboard styles and compatibility

The default starter keeps server environment validation in `src/env.server.ts` with T3 Env Core and Zod. Dashboard code can access explicitly public `PUBLIC_*` environment values. The browser build rejects imports from server-only files and framework server entry points.

Register `src/dashboard/global.css` as `dashboard.styles`. Import `aonida/dashboard.css` first for the built-in Dashboard, then add application styles and Tailwind utility sources. The framework supplies the Vite and Tailwind pipeline. Keep custom styles in the application and use explicit `@source` entries when extension code lives outside its Dashboard directory.

Dashboard extensions can import shared components from `aonida/ui`, standard icons from `aonida/icons`, and navigation and extension contracts from `aonida/dashboard`. The built-in Dashboard uses owned shadcn/Base UI components and the official Medusa Tailwind CSS v4 preset. Use semantic utilities such as `bg-ui-bg-base` and `text-ui-fg-subtle`. See [Dashboard design system](docs/aonida/dashboard-design.md).

Set `branding: { name, logo }` in the browser-side Dashboard config to supply the application identity. Both properties are optional. A name by itself replaces the default logo with the application name. Set `dashboard.favicon` in `app.config.ts` to an application SVG, PNG or ICO file. The default wordmark uses outlined Chillax Medium glyphs by Indian Type Foundry, and the interface uses Inter. [Chillax on Fontshare](https://www.fontshare.com/fonts/chillax)

The CLI prefers `AONIDA_URL` and `AONIDA_API_KEY`. The setup endpoint prefers `AONIDA_SETUP_TOKEN`. Earlier environment names still work as fallbacks. Existing session cookies, API credentials, webhook events, cache tags, browser preferences, advisory locks, and database identifiers retain their compatibility values. MCP clients discover the current `aonida_*` tool names with `tools/list`. Existing pre-release projects use `app.config.ts`, new package imports, and a fresh application build. For source-based migration files that import the former framework package, update the import path and preserve the migration name and SQL.
