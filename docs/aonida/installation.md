# Install and configure

The owner-controlled framework, SDK and creator use Apache-2.0. Each package includes the license. The starter carries the license for its supplied code in `LICENSE.aonida`. This does not select a license for your own application code. Preserve third-party notices. Review the [password policy and optional exclusions](password-screening.md) before deployment.

Use a registry containing the matching release of both `create-aonida` and `aonida`. The creator installs dependencies by default. With `--no-install`, run `bun install` in the new directory.

```sh
bun create aonida my-project
cd my-project
cp .env.example .env
```

Set `DATABASE_URL`, `AONIDA_AUTH_SECRET` and `AONIDA_SETUP_TOKEN` in the private `.env` file. Generate each secret independently with `openssl rand -hex 32`. Keep the setup token private and remove it after provisioning the initial administrator. The starter needs a PostgreSQL URL even for offline validation and builds. Those commands load the configuration without connecting to the database.

Run source commands with Bun from the project root, including `bun run aonida config:validate --json`, `bun run aonida types:generate`, migration commands and `bun dev`. Keep the starter's relative `.js` specifiers for TypeScript files. Bun resolves these imports and scans the configuration graph for generated facade bindings. Direct Node execution of `app.config.ts` does not provide either facility. Avoid keeping compiled JavaScript beside matching TypeScript sources as it can shadow them. Use `bun run build` and run the compiled application as described below.

For an existing Bun project, run `bun add aonida`. Install Zod 4 if importing it in your models. The minimal configuration below assumes an existing article model. Save the configuration in `app.config.ts`.

```ts
import { Config } from 'aonida'
import article from './src/models/article.many.js'

export default Config({
  database: { url: process.env.DATABASE_URL! },
  models: [article],
})
```

## Registered feature companions

Register each module in a direct, literal `modules: [...]` array inside the default `Config({ ... })` call before its companion files are considered. Each array item must be an imported module value or an imported module factory call. Use a distinct import path per module. Spreads, computed properties and other dynamic module expressions have unknown ownership, so their companions are skipped.

For a registered local or installed module, the CLI discovers `dashboard/index.tsx`, Dashboard catalogs in `dashboard/i18n/<locale>.ts`, and server catalogs in `notifications/emails/i18n/<locale>.ts` or `notifications/sms/i18n/<locale>.ts`. Local module imports use the directory containing the module declaration as their owner root. Package imports use the matching package root from `package.json`, falling back to the resolved entry directory if no matching package metadata is found. A module's `services/` files remain server implementation details and are never exposed automatically. An optional application Dashboard entry is `dashboard.tsx`. Set `dashboard.entry` to override it for custom layouts.

Validation, `app:info`, type generation, development and builds use the same discovery result. The portable manifest is generated at `.aonida/features.json`. Builds carry it as `.aonida/build/features.json`. Do not edit either generated file. Development refreshes discovery after source additions, renames and removals. A production start serves the completed build without searching source directories.

On a fresh database, install the framework's bundled migrations first. Then create and apply the migration for your declared models:

```sh
bun run aonida config:validate
bun run aonida migrate
bun run aonida migration:create initial
# Review any generated migration before applying it.
bun run aonida migrate
bun dev
```

Complete initial setup on a trusted development host before running production. Production disables both setup routes and the setup form, even when a token is configured. Open the Dashboard at the address printed by the CLI. Use the setup token to create the first administrator and choose the project’s default locale. Content queries can return HTTP 503 until the locale is initialized. Check `bun run aonida doctor --json` for local readiness and use the authenticated Dashboard diagnostics for provisioning status.

Anonymous reads are limited to explicitly public content. Set `contentAPI: { anonymous: false }` in `Config` to require an API key. Use a boolean value. A string such as `'false'` fails configuration validation.

Startup checks readiness and refuses pending migrations. It does not apply schema changes. The default local listener is intended to sit behind a TLS-terminating reverse proxy in production; configure the public `AUTH_BASE_URL` and preserve the original `Host` header.

**Production login requirement.** The built-in production HTTP server refuses single-factor configuration before opening a listener. The unmodified starter is for development. Configure `authentication.requireEmailCode: true`, a delivering `providers.email` adapter and a server-only `authentication.authorizePasswordRecovery` callback that consumes fresh independent approval for the specific account. Combined mode excludes passwordless email OTP, email-only recovery and Remote MCP. Do not expose the development server as a fallback.

Human browser sessions require fresh sign-in after 60 minutes without server-accepted foreground activity or 24 hours from authentication, whichever comes first. Polling does not renew access. Existing sessions from before this policy require sign-in again. Preserve work before cutover.

Set `NODE_ENV=production` on all production processes including maintenance commands. Run `bun run aonida config:validate --json` with that environment before cutover. Verify delivery, independent mailbox protection, trusted ingress, enrollment and recovery proofing. Stop old writers and revoke old sessions and grants before admitting users. Configuration validation cannot verify those operational controls.

## Deploy a built application

Start with one HTTP process and PostgreSQL. Supply independent email delivery and recovery proofing even for a small editorial team. Add durable storage for uploads. Ordinary manual publication and published reads need neither Redis nor a Jobs process.

| Setting | Where it belongs |
| --- | --- |
| `DATABASE_URL` → `database.url` | Server only. The starter evaluates it at build and runtime. A syntactically valid placeholder can be used for an offline build if your own configuration performs no queries. Supply the actual database at migration and runtime. |
| `AONIDA_AUTH_SECRET` | High-entropy server secret shared across processes of one installation. Explicit `authentication.secret` takes precedence. Do not hard-code it in the server bundle. |
| `AUTH_BASE_URL` | Public HTTPS origin including any nonstandard port. No credentials, subpath, query or fragment. Explicit `authentication.baseURL` takes precedence. Trusted origins default to this origin. |
| `NODE_ENV`, `PORT` | Set production explicitly. HTTP listens on 127.0.0.1, port 4173 by default. Give each local replica a different port. |
| `AONIDA_SETUP_TOKEN` | Temporary bootstrap secret on the trusted setup host only. |
| `providers.email`, `authentication` | Supply a delivering adapter with sender, server-side credentials if needed, combined login and the independent recovery callback above. Use `smtpAdapter` from `aonida/email/smtp` for SMTP. Protect delivery with TLS. |
| `providers.storage` | For local Media, import `localStorage` from `aonida/storage/local`. Set `storage: { media: localStorage({ directory: '/srv/cms/media', durable: true }) }` under providers only after mounting persistent storage there. The flag asserts durability. It cannot provide it. |

Keep secrets out of client modules, project archives, command arguments and logs. A server build includes your configuration code. Read deployment values at runtime. Review both browser and server output before transfer.

From a project with a reviewed lockfile, after bootstrap and configuration, build with Bun in a separate directory from any running version.

```sh
export NODE_ENV=production
bun install --frozen-lockfile
bun run aonida config:validate --json
bun run build
bun run aonida migration:status --json
```

Check each history for pending or incompatible entries even when the status command exits zero. Follow the [upgrade procedure](migrations.md#native-installations-and-upgrades) before starting the new version. Run the following in a fresh runtime directory containing the matching package manifest, lockfile, migration tree, complete `.aonida/build/` directory and any application-owned runtime files. Keep relative paths intact. Local tarball dependencies must be available during installation.

```sh
export NODE_ENV=production
bun install --production --frozen-lockfile
bun start
```

For a Node.js HTTP process with the same dependencies and environment, use `node node_modules/.bin/aonida start` with a symlinked executable. Build with Bun even when another package manager installs dependencies. Keep a matching full project for the worker and maintenance commands. They load `app.config.ts` and its source imports. Never run migrations from a newer source checkout against a different deployed schema.

Terminate TLS on a trusted proxy that can reach the same loopback interface. A separate container normally has its own loopback. Preserve Host, paths, request bodies and Set-Cookie headers. Strip untrusted forwarding headers. Set `authentication.trustedProxyHeader` only for an address header overwritten by the trusted proxy. Otherwise rate limiting can see the proxy as one client. Limit streamed and fixed-size requests at ingress, including uploads. Keep the listener private, route only required paths and avoid shared caching of authenticated responses.

For a container with a read-only application tree, mount writable temporary space and a separate persistent Media directory. Check ownership **after mounting**, using the same numeric user as HTTP and workers. Local Storage needs to create, sync, hard-link and remove files on the same filesystem. A healthy readiness endpoint can coexist with a read-only Media mount. Test an authorized upload and download through the proxy, then repeat the read after replacement. For a storage preparation failure, check the volume and permissions before retrying.

Before opening traffic, run `bun run aonida doctor --json` from the full project. Verify [readiness and workers](application.md#operating-an-app), a fresh Dashboard sign-in, a known published query and an authorized Media read. Drain and signal the old process with SIGTERM. Give handlers time to finish and check that database sessions close. Keep the previous build and a [paired backup](migrations.md#recovering-application-data-and-media).

## Upgrading the session secret setting

Before switching binaries, copy the **same value** from `BETTER_AUTH_SECRET` to `AONIDA_AUTH_SECRET` on every host and worker. Keep the prior environment available for rollback. An explicit `authentication.secret` takes precedence. Do not rotate the key during this upgrade. With the same policy and origin, check a pre-upgrade session, a fresh sign-in and logout. If you roll back, restore the previous binary with its original setting. Never print the secret or session cookies.
