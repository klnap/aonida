# aonida.

The modern headless CMS for editors, developers, and agents.

Made for editors.<br>
Built for developers.<br>
Ready for agents.

The name takes inspiration from the Aonides, a classical poetic name for the Muses associated with Aonia and Mount Helicon.

## Create an application

The current distribution can be installed from packed artifacts in a local registry. Public npm installation depends on a published release.

```sh
bun create aonida my-project
cd my-project
cp .env.example .env
```

Set `DATABASE_URL` to a PostgreSQL database URL. Generate independent secrets with `openssl rand -hex 32` and set `BETTER_AUTH_SECRET` and `AONIDA_SETUP_TOKEN` in `.env`. The setup token grants one-time administrator provisioning authority. Keep the environment file private.

```sh
bun run aonida migration:create initial
bun run aonida migrate
bun dev
```

Open the Dashboard at the local address reported by the CLI and complete protected initial administrator setup using the configured setup token. The runtime checks database and authentication readiness and refuses to serve an application with pending migrations. Migration creation and application are explicit operations; production startup never applies migrations automatically.

## Models and configuration

The generated project has one primary configuration, `aonida.config.ts`:

```ts
import { defineConfig } from 'aonida'
import { articles } from './src/models/articles.js'
import { pages } from './src/models/pages.js'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [articles, pages],
})
```

Model definitions use the exported native `Collection` / `Singleton` contracts. Modules are registered explicitly in `modules`; they can provide models, field types, model extensions and lifecycle hooks. See `packages/create-aonida/starter/src/models/` for the starter examples. Application-owned migrations live in `migrations/orm/`. The framework records its initial schema in the same migration history.

## Transactional email

The runtime exposes one provider-independent Email Service. Without an adapter it uses a safe console sink that logs only recipient and subject and reports that it did not deliver the message. Password recovery and email OTP are enabled only when the configured adapter declares delivery capability.

Use the SMTP provider when the project needs mail delivery.

```ts
import { defineConfig } from 'aonida'
import { smtpAdapter } from 'aonida/email/smtp'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [],
  email: smtpAdapter({
    host: process.env.SMTP_HOST!,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === '1',
    requireTLS: process.env.SMTP_REQUIRE_TLS !== '0',
    auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASSWORD! },
    from: { name: 'Example CMS', address: process.env.SMTP_FROM! },
  }),
})
```

SMTP credentials stay in server configuration. Port 465 uses implicit TLS by default; other ports require STARTTLS unless `requireTLS: false` is explicitly configured. For local delivery, point the adapter to Mailpit, for example `host: '127.0.0.1', port: 1025, requireTLS: false`, then inspect messages in its web UI. The adapter reports SMTP acceptance, not delivery to a recipient's inbox.

Trusted server runtime code and server modules can send a message with raw HTML/plain text or a React element: `await cms.email.send({ to, subject, html, text })` or `await cms.email.send({ to, subject, react: <MyEmail /> })`. React elements are rendered to HTML and plain text on the server before the provider-neutral message reaches an adapter. Messages require a sender (per-message or `email.from`) and at least one body. The API also supports CC, BCC, reply-to, and bounded in-memory attachments. `cms.email.sendTemplate()` renders the built-in invitation, email OTP, recovery, and set-password messages; `email.brandName`, `logoUrl`, `defaultLocale`, `resolveLocale`, `translations`, and kind-specific React component `templates` configure branding, localization, and overrides. Email delivery is direct and synchronous; it does not depend on the job system. Keep email components and `cms.email` in server-only modules.

Use `bun run aonida migration:create <name>` to generate a reviewed migration, `bun run aonida migrate` to apply it and `bun run aonida migration:status` to inspect migration state. `bun run aonida types:generate [output-file]` generates Content API types from the configured models.

## Dashboard and application extensions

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

Set `dashboard: { entry: './src/dashboard/index.tsx' }` in `aonida.config.ts`. Add the server-side module to `modules` with the same stable ID and its interface translations.

```ts
import type { Module } from 'aonida'

export const example = {
  id: 'example',
  dashboardTranslations: { en: { navigation: { reference: 'Editorial reference' } } },
} satisfies Module
```

Routes and Home widgets belong to the registered server module. Set `extensions[].homeWidgets` to an array of `{ id, label, component }` contributions. Editors can save a personal Home layout, and administrators can set a project default. Widget IDs stay stable across releases.

See [Playground’s Dashboard configuration](apps/playground/dashboard/config.tsx) for registered routes, navigation sections, and a lazy Rich Text extension.

Media and CMS Settings are pinned below the editorial navigation. Automatic navigation groups upload collections under Media Library. Applications can still place a specific upload collection in their custom navigation. The account menu opens personal settings and the sidebar layout editor. CMS Settings opens a dedicated navigation context in the same workspace. To place a registered page or extension route there, set `settings: { group: "general" }`. Other groups are `access`, `integrations`, and `system`. Set `settings.order` to position the page within its group.

Collection columns can show a thumbnail beside a value or in a dedicated column. Set `thumbnail` to an unconditional root `assetUsage` field to place it beside a scalar column. Add the asset field itself to show it as a separate column.

```ts
admin: {
  columns: [
    { field: 'title', thumbnail: 'illustration', width: 'wide' },
    { field: 'illustration', label: 'Illustration', width: 'compact', visible: false },
  ],
}
```

Application storage and translation adapters implement the exported `StorageAdapter` and `TranslationAdapter` contracts. Consumer code composes an `Application` with `createApplication(config)` and performs document work through `app.execute(operation, input, { principal })`. Low-level Runtime creation is reserved for framework internals and trusted repository tooling.

In **Settings → Localization**, pick a language preset or enter a custom BCP 47 code. aonida suggests a display name and a local Circle Flag. Administrators can change or clear the flag independently of the content locale. The workspace locale and publication perspective are separate controls.

The local Playground uses the `aonida` database at `127.0.0.1:55432`. To start it from the repository root, run:

```sh
bun run db:up
bun run db:migrate
bun run dashboard
```

Open [Dashboard](http://127.0.0.1:4178/dashboard/). On an initialized project, `bun run db:seed` adds editorial examples to the same database using local media fixtures and preserves existing records and administrator credentials.

## Commands and production

Generated scripts are `bun dev`, `bun build` and `bun start`. The framework CLI is available as the project-local `aonida` executable; use `bun run aonida ...` so package managers do not resolve an unrelated global command. Run `bun run aonida --help` for supported commands.

`bun build` writes the server configuration and Dashboard assets to the Git-ignored `.aonida/build/` directory. Deploy that directory with the project's installed dependencies, application migrations, and environment configuration. Run `bun start` from the project directory. The production process loads the compiled server configuration and serves the built Dashboard over a loopback listener.

Set `BETTER_AUTH_SECRET` and `AUTH_BASE_URL` to the production secret and public HTTPS origin. Configure the reverse proxy to terminate TLS and preserve the original `Host` header. The listener defaults to port 4173 and accepts `PORT`. A trusted proxy IP header, if configured, must be set by your reverse proxy after stripping incoming values. Check `/health/ready` and shut down with SIGINT or SIGTERM. In development, Vite reloads browser changes and Bun reloads changed server configuration and model modules. Restart `bun dev` after changing environment variables.

To deliver cache invalidations, configure `delivery.outbox` with stable target names and a dispatcher, then run `bun run aonida outbox:process` from a trusted scheduled job. The command processes one batch. PostgreSQL owns claims and retries.

Trusted application modules can register typed background handlers with `defineJob`. Use `bun run aonida jobs:process [limit]` for one bounded PostgreSQL batch or `bun run aonida jobs:worker` for a persistent worker. Serverless deployments should call `runtime.jobs.processBatch()` from a provider-triggered endpoint. See [Jobs and scheduling](docs/jobs.md) for retry, recurrence, cancellation and delivery guarantees.

Future publication, unpublication, and publication windows use the existing publication lifecycle and Native Jobs. See [Publication scheduling](docs/publication-scheduling.md) for review binding, transaction behavior, downtime semantics, and current limits.

Multi-document editorial changes use the native Content Releases workspace and reuse each model's publication operations. See [Content releases](docs/content-releases.md) for version binding, atomicity, authorization, scheduling, and supported reference combinations.

The native Content Calendar projects publication schedules, window boundaries and scheduled Content Releases into month, week and agenda views. It does not own scheduling state. See [Content Calendar](docs/content-calendar.md) for range queries, timezone behavior and authorization integration requirements.

Use a scoped Secret Key from **Account → API Keys** in `AONIDA_API_KEY` for Management and local MCP commands. Publishable Keys are public identifiers for Content API clients. The CLI requires an explicit local target through `--url` or `AONIDA_URL`.

```sh
bun run aonida management --help
bun run aonida status --url http://127.0.0.1:4173 --json
bun run aonida mcp --url http://127.0.0.1:4173
```

Remote MCP requires `remoteMcp: { resource: 'http://127.0.0.1:4173/mcp' }` on the same origin as `AUTH_BASE_URL`. Each connection uses an administrator-approved OAuth grant limited by permission, model and locale. See the [official Agent Skill](skills/aonida/SKILL.md) for editorial workflows and tool contracts.

## Headless SDK

Frontend applications can install the independent SDK without the CMS runtime:

```sh
bun add @aonida/sdk
```

Generate `content.generated.ts` in the CMS project with `bun run aonida types:generate content.generated.ts` and make those types available to the frontend.

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

const client = createClient<ContentSchema>({ url: 'http://127.0.0.1:4173', locale: 'en' })
const articles = await client.find({ collection: 'articles', select: { title: true } })
```

Public reads use the published representation and honor explicit grants on models and fields. Pagination and Content API errors use the same contract in the SDK and the HTTP API. The Content API accepts anonymous reads by default for compatibility; set `contentAPI.anonymous: false` to require an API key. Anonymous access never overrides a supplied invalid key. Publishable Keys (`pk_`) narrow explicitly public model, field, operation, query-capability and locale grants. Secret Keys (`sk_`) are confidential machine principals for Management API operations and authorized integrations. Both are stored in the existing Better Auth API-key table, disclose their full value once, and retain independent expiry, revocation and rotation.

## Maintainer workspace

The Bun workspace contains framework packages in `packages/`, the reference consumer in `apps/playground/`, the website in `apps/web/`, and the example module in `modules/example/`. The default starter is owned by `packages/create-aonida/starter/`. Main distributed packages are `aonida`, `@aonida/sdk` and the creator `create-aonida`; `aonida` ships API, CLI, MCP, Dashboard, Runtime, Modules and Providers. See [Architecture foundation](docs/architecture/foundation.md), [Notifications and Inbox](docs/notifications.md) and [AGENTS.md](AGENTS.md) for maintainer boundaries and verification guidance.

The frozen Medusa reference and the [historical Playground guide](docs/archive/playground-reference.md) preserve earlier implementation evidence. Graphify runs locally for framework maintainers.

Run `bun install --frozen-lockfile` and `bun run build` from the workspace root. The project-local Vite+ CLI schedules independent builds through the graph in `vite.config.ts`. SDK builds use `vp pack`. The maintained Dashboard stylesheet build uses Vite+. Installed projects use the framework's Vite-based Dashboard commands and have no `vp` dependency.

Run `bun run check:tooling` for Vite+ formatting and type-aware lint checks on maintained build configuration. This deterministic check uses the local task cache. Builds that replace output trees and stateful commands run without caching. TypeScript still emits declarations and checks the framework's file-level module boundaries. Bun runs existing Bun-specific suites. The Cloudflare provider keeps Vitest with its Workers plugin. Dependency Cruiser, Graphify, and the Next.js website keep their existing responsibilities.

## Dashboard styles and compatibility

The default starter keeps server environment validation in `src/env.server.ts` with T3 Env Core and Zod. Dashboard code can access explicitly public `PUBLIC_*` environment values. The browser build rejects imports from server-only files and framework server entry points.

Register `src/dashboard/global.css` as `dashboard.styles`. Import `aonida/dashboard.css` first for the built-in Dashboard, then add application styles and Tailwind utility sources. The framework supplies the Vite and Tailwind pipeline. Keep custom styles in the application and use explicit `@source` entries when extension code lives outside its Dashboard directory.

Dashboard extensions can compose `Page` and `Section` from `aonida/dashboard`. The Dashboard uses the Base UI Rhea preset `b1au696eW`, the official `sidebar-08` inset layout, and the light and dark colors from Medusa v2.23.1. Override semantic tokens in your global CSS. Field fills use `--field-background` and field borders use `--input`. The Dashboard uses standard rounded corners based on `--radius: 0.6rem` and the preset’s derived radius tokens. [shadcn preset](https://ui.shadcn.com/create?preset=b1au696eW) · [sidebar-08](https://ui.shadcn.com/blocks/sidebar#sidebar-08) · [Medusa color tokens](https://github.com/medusajs/medusa/blob/c2e715d7ee2aafae72bf7d4866b8795536e968c5/packages/design-system/ui-preset/src/theme/tokens/colors.ts)

Set `branding: { name, logo }` in the browser-side Dashboard config to supply the application identity. Both properties are optional. A name by itself replaces the default logo with the application name. Set `dashboard.favicon` in `aonida.config.ts` to an application SVG, PNG or ICO file. The default wordmark uses outlined Chillax Medium glyphs by Indian Type Foundry, and the interface uses Inter. [Chillax on Fontshare](https://www.fontshare.com/fonts/chillax)

The CLI prefers `AONIDA_URL` and `AONIDA_API_KEY`. The setup endpoint prefers `AONIDA_SETUP_TOKEN`. Earlier environment names still work as fallbacks. Existing session cookies, API credentials, webhook events, cache tags, browser preferences, advisory locks, and database identifiers retain their compatibility values. MCP clients discover the current `aonida_*` tool names with `tools/list`. Existing pre-release projects use `aonida.config.ts`, new package imports, and a fresh application build. For source-based migration files that import the former framework package, update the import path and preserve the migration name and SQL.
