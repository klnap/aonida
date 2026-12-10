# Install and configure

Generate a consumer project with `bun create aonida my-project`, then install dependencies with Bun. For an existing Bun project, run `bun add aonida` to install the framework, Dashboard, CLI and integrated SDK. The generated `aonida.config.ts` is the code-first application configuration. Set `DATABASE_URL`, `BETTER_AUTH_SECRET`, and `AONIDA_SETUP_TOKEN` in the private `.env` file.

```ts
import { defineConfig } from 'aonida'
import { articles } from './src/models/articles.js'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [articles],
})
```

Apply schema changes explicitly, then start the application:

```sh
bun run aonida migration:create initial
bun run aonida migrate
bun dev
```

Startup checks readiness and refuses pending migrations. It does not apply schema changes. The default local listener is intended to sit behind a TLS-terminating reverse proxy in production; configure the public `AUTH_BASE_URL` and preserve the original `Host` header.

Use Bun to install, develop, and build. A built application can run in production with Bun or with Node.js. For Node.js, supply the project environment and run:

```sh
node node_modules/aonida/dist/cli.js start
```
