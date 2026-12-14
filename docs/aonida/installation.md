# Install and configure

The owner-controlled framework, SDK and creator use Apache-2.0. Each package includes the license. The starter carries the license for its supplied code in `LICENSE.aonida`. This does not select a license for your own application code. Preserve third-party notices. Review the [password policy and optional exclusions](password-screening.md) before deployment.

Use a registry containing the matching release of both `create-aonida` and `aonida`. The creator installs dependencies by default. With `--no-install`, run `bun install` in the new directory.

```sh
bun create aonida my-project
cd my-project
cp .env.example .env
```

Set `DATABASE_URL`, `BETTER_AUTH_SECRET` and `AONIDA_SETUP_TOKEN` in the private `.env` file. Generate each secret independently with `openssl rand -hex 32`. Keep the setup token private and remove it after provisioning the initial administrator. The starter needs a PostgreSQL URL even for offline validation and builds. Those commands load the configuration without connecting to the database.

For an existing Bun project, run `bun add aonida`. Install Zod 4 if importing it in your models. The minimal configuration below assumes an existing article model. Save the configuration in `app.config.ts`.

```ts
import { defineConfig } from 'aonida'
import { article } from './src/models/article.many.js'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [article],
})
```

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

Anonymous reads are limited to explicitly public content. Set `contentAPI: { anonymous: false }` in `defineConfig` to require an API key. Use a boolean value. A string such as `'false'` fails configuration validation.

Startup checks readiness and refuses pending migrations. It does not apply schema changes. The default local listener is intended to sit behind a TLS-terminating reverse proxy in production; configure the public `AUTH_BASE_URL` and preserve the original `Host` header.

**Production login requirement.** The built-in production HTTP server refuses single-factor configuration before opening a listener. The unmodified starter is for development. Configure `authentication.requireEmailCode: true`, a delivering `providers.email` adapter and a server-only `authentication.authorizePasswordRecovery` callback that consumes fresh independent approval for the specific account. Combined mode excludes passwordless email OTP, email-only recovery and Remote MCP. Do not expose the development server as a fallback.

Human browser sessions require fresh sign-in after 60 minutes without server-accepted foreground activity or 24 hours from authentication, whichever comes first. Polling does not renew access. Existing sessions from before this policy require sign-in again. Preserve work before cutover.

Set `NODE_ENV=production` on all production processes including maintenance commands. Run `bun run aonida config:validate --json` with that environment before cutover. Verify delivery, independent mailbox protection, trusted ingress, enrollment and recovery proofing. Stop old writers and revoke old sessions and grants before admitting users. Configuration validation cannot verify those operational controls.

Run `bun run build` in the project root. Retain `.aonida/build/`, installed dependencies and the migration directory. A built application can run in production with Bun or with Node.js. For Node.js, supply the project environment and run:

```sh
node node_modules/.bin/aonida start
```
